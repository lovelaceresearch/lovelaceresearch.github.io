import json, base64, io, numpy as np
from PIL import Image
import umap
P = json.load(open('projects.json')); E = np.load('embeddings.npz')
out = {"projects": [], "spaces": {}}
def b64(f, w, q=72):
    im = Image.open(f).convert('RGB'); im.thumbnail((w, w * 2))
    buf = io.BytesIO(); im.save(buf, 'JPEG', quality=q, optimize=True)
    return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()
for p in P:
    fs = p['image_files']
    out["projects"].append(dict(slug=p['slug'], title=p['title'], client=p['client'], discipline=p['discipline'],
        year=p['year'], archived=p['archived'], url=p['url'],
        summary=p['description'].split('\n')[0][:420], chars=len(p['description']),
        thumb=b64(fs[0], 220) if fs else None,
        gallery=[b64(f, 440, 68) for f in fs[1:5]],
        credits=p.get('credits', []), funding=p.get('funding')))   # shown on the Fact sheet card
KS = list(range(2, 33))   # the viewer steps through k one axis at a time
for name in ['text', 'image', 'combined']:
    X = E[name].astype(np.float64)
    Xc = X - X.mean(0)
    U, S, Vt = np.linalg.svd(Xc, full_matrices=False)
    ncomp = len(P) - 1
    scores = (U * S)[:, :ncomp]           # PC scores
    var = (S ** 2)[:ncomp]; evr = var / (S ** 2).sum()
    # sign convention: make the largest-|score| project positive for stability
    Vt = Vt[:ncomp].copy(); mean = X.mean(0)
    for j in range(ncomp):
        if scores[np.argmax(np.abs(scores[:, j])), j] < 0: scores[:, j] *= -1; Vt[j] *= -1
    VQ = np.load('vocab.npz'); VE = VQ['emb'].astype(np.float64)
    vocab_a = np.round(VE @ Vt.T, 5).tolist(); vocab_c = np.round(VE @ mean, 5).tolist()
    cos = X @ X.T
    # one UMAP layout per k, fitted together (AlignedUMAP) so that item i stays near where it was for the neighbouring k:
    # each layout is as spread out as a separate fit, but stepping through k reads as one continuous motion
    al = umap.AlignedUMAP(n_neighbors=8, min_dist=0.3, random_state=7, metric='euclidean',
                          alignment_regularisation=0.03, alignment_window_size=3).fit(
        [scores[:, :k] for k in KS], relations=[{i: i for i in range(len(P))} for _ in KS[1:]])
    um = {}
    for k, r in zip(KS, al.embeddings_):
        r = np.asarray(r, dtype=np.float64); r = (r - r.mean(0)) / r.std(0)
        um[k] = np.round(r, 4).tolist()
    out["spaces"][name] = dict(scores=np.round(scores, 5).tolist(), evr=np.round(evr, 5).tolist(),
                               cos=np.round(cos, 4).tolist(), umap=um,
                               Vt=base64.b64encode(Vt.astype('<f4').tobytes()).decode(),
                               mean=base64.b64encode(mean.astype('<f4').tobytes()).decode(),
                               vocab_a=vocab_a, vocab_c=vocab_c)
    out["vocab"] = [str(t) for t in VQ['terms']]
    print(name, 'EVR first 10:', np.round(evr[:10] * 100, 1), 'cum10', round(evr[:10].sum() * 100, 1))
json.dump(out, open('data.json', 'w'))
tpl = open('template.html').read()
js = json.dumps(out, ensure_ascii=False).replace('</', '<\\/')
# every project has its own address, /<slug>: the web app reads this list to serve the page there (web/next.config.ts)
SLUGS = [p['slug'] for p in out['projects']]
TAKEN = {'', 'about', 'emex', 'tools', 'office', 'rnd', 'convergence-design', 'interaction-convergence', 'assets', 'data', 'fonts', 'images'}
assert len(set(SLUGS)) == len(SLUGS) and not TAKEN & set(SLUGS), 'slugs must be unique and not collide with other routes'
json.dump(SLUGS, open('../web/emex-slugs.json', 'w'), indent=1)
OUT = '../web/public/emex/index.html'   # the site's main page; older releases are kept in archive/
open(OUT, 'w').write(tpl.replace('__DATA__', js))
import os; print(OUT, round(os.path.getsize(OUT) / 1e6, 2), 'MB')
