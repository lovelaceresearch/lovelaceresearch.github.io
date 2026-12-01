#!/usr/bin/env python3
"""Build the site from our own projects: mine/projects.json + mine/embeddings.json -> mine/data.json,
web/public/emex/index.html and web/emex-slugs.json.      Run from anywhere:  python3 emex/scripts/build_mine.py

Needs numpy and Pillow only. The UMAP layouts are a small numpy version of UMAP (fine for a few dozen projects);
build_data.py, the original pipeline, uses umap-learn.
Embeddings come from onnx-community/embeddinggemma-2-ONNX (q4, text + vision), run in the browser:
text "title: T | text: S", image = the thumbnail at 768 px, combined = that text followed by the image. S is the summary
followed by the body (subheadings kept as short sentences); the model reads long texts whole (the essay is about 1 900 tokens).

Besides the page it writes two files the page fetches when it is idle (both depend on the projects, so rebuild them together):
  web/public/emex/basis.bin    each space's PCA axes (768-d) and mean, float32: places a model-embedded phrase, draws a vector
  web/public/emex/lexicon.bin  every word in emex/lexicon.npz (scripts/build_lexicon.py) projected onto every space's axes, int8:
                               single-word searches need no model in the browser
"""
import base64, hashlib, io, json, re, shutil, struct, subprocess, urllib.parse, urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

EMEX = Path(__file__).resolve().parents[1]
WEB = EMEX.parent / 'web'
P = json.loads((EMEX / 'mine/projects.json').read_text())
E = json.loads((EMEX / 'mine/embeddings.json').read_text())
N = len(P)
assert E['slugs'] == [p['slug'] for p in P], 'embeddings are for a different list of projects: run them again'


def thumb(p, w=220):
    # a project whose thumbnail is its film shows a frame of it wherever the picture has to stand still
    still = WEB / 'public' / p['video']['poster'].lstrip('/') if p.get('thumbVideo') else WEB / f"public/emex/img/{p['slug']}.avif"
    im = Image.open(still).convert('RGB')
    cw = min(im.width, im.height * 3 // 4)   # the map's tile is 3 : 4: a wider picture or film keeps its middle
    im = im.crop(((im.width - cw) // 2, 0, (im.width + cw) // 2, im.height))
    im.thumbnail((w, w * 2), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=80, optimize=True)
    return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()


def umap_layout(X, init, n_neighbors=8, a=0.992, b=1.112, epochs=500):
    """UMAP's graph and loss, optimised full-batch from a given start (a, b: min_dist 0.3)."""
    n = len(X)
    D = np.linalg.norm(X[:, None] - X[None], axis=2)
    k = min(n_neighbors, n - 1)
    W = np.zeros((n, n))
    for i in range(n):
        nb = np.argsort(D[i])[1:k + 1]
        d = D[i, nb]
        rho, lo, hi = d.min(), 1e-6, 1e3
        for _ in range(64):
            s = (lo + hi) / 2
            if np.exp(-np.maximum(d - rho, 0) / s).sum() > np.log2(k):
                hi = s
            else:
                lo = s
        W[i, nb] = np.exp(-np.maximum(d - rho, 0) / s)
    W = W + W.T - W * W.T
    Y = init.copy()
    for t in range(epochs):
        diff = Y[:, None] - Y[None]
        d2 = (diff ** 2).sum(2) + np.eye(n)
        q = 1 / (1 + a * d2 ** b)
        pull = -2 * a * b * d2 ** (b - 1) * q * W
        push = 2 * b / (d2 + 1e-3) * q * (1 - W) * (2 * k / n)
        coef = pull + push
        np.fill_diagonal(coef, 0)
        grad = (coef[:, :, None] * diff).sum(1)
        Y += 0.12 * (1 - t / epochs) * np.clip(grad, -4, 4)
    return Y


def align(Y, ref):
    """Rotate / mirror Y onto ref (both centred), so a project stays near where it was for the neighbouring k."""
    U, _, Vt = np.linalg.svd(Y.T @ ref)
    return Y @ (U @ Vt)


def map_video(src):
    """The map draws a film as a 3 : 4 thumbnail, at most ~400 device px wide: a 420 × 560 copy (cropped as the map crops it)
    looks the same there and is a twentieth of the bytes and of the decoding. Needs ffmpeg; without it the full film is used."""
    full = WEB / 'public' / src.lstrip('/'); small = full.with_suffix('.map.mp4')
    if not small.exists() or small.stat().st_mtime < full.stat().st_mtime:
        if not shutil.which('ffmpeg'):
            print('no ffmpeg: the map plays the full film', src); return src
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', full, '-an', '-vf',
                        "crop='min(iw,ih*3/4)':'min(ih,iw*4/3)',scale=420:560:flags=lanczos,format=yuv420p",
                        '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryslow', '-crf', '20', '-movflags', '+faststart', small], check=True)
    return url(small)


# ---- media index: everything a picture or film needs before it loads, so the page can reserve its space, show a soft 16 px
# preview at once, pick the smallest copy that is sharp on the visitor's screen, and cache every file for good (?v=content hash)
PUB = WEB / 'public'
MEDIA = {}
VIMEO_CACHE = EMEX / 'mine/vimeo.json'
VC = json.loads(VIMEO_CACHE.read_text()) if VIMEO_CACHE.exists() else {}
UA = {'User-Agent': 'Mozilla/5.0 (compatible; site-build)'}


def fetch(u):
    """GET a URL (Python's own certificate store is missing on some installs: curl, which uses the system's, is the fallback)."""
    try: return urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=20).read()
    except Exception: return subprocess.run(['curl', '-sfL', '-A', UA['User-Agent'], u], check=True, capture_output=True, timeout=30).stdout


def ver(f):
    return hashlib.sha1(f.read_bytes()).hexdigest()[:10]


def url(f):
    return f"/{f.relative_to(PUB)}?v={ver(f)}"


def lqip(im):
    """16 px wide WebP inside an SVG that blurs it (as Next.js does): smooth, ~0.5 KB, needs nothing to load."""
    im = im.convert('RGB'); w = 16; h = max(1, round(im.height * w / im.width))
    b = io.BytesIO(); im.resize((w, h), Image.LANCZOS).save(b, 'WEBP', quality=45)
    svg = (f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 {w} {h}' preserveAspectRatio='none'>"
           "<filter id='b' color-interpolation-filters='sRGB'><feGaussianBlur stdDeviation='.9'/>"
           "<feComponentTransfer><feFuncA type='discrete' tableValues='1 1'/></feComponentTransfer></filter>"
           f"<image width='{w}' height='{h}' preserveAspectRatio='none' filter='url(#b)' href='data:image/webp;base64,{base64.b64encode(b.getvalue()).decode()}'/></svg>")
    return 'data:image/svg+xml,' + urllib.parse.quote(svg, safe='')   # fully escaped: usable as url(...) inside a style attribute


def ff(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *map(str, args)], check=True)


def media_image(src):
    if src in MEDIA: return
    f = PUB / src.lstrip('/'); im = Image.open(f); w, h = im.size
    e = dict(w=w, h=h, lq=lqip(im), u=url(f))
    if f.suffix == '.avif' and w > 1150:   # a card is 440 px wide: 960 px is sharp there on a 2× screen; the page takes the full one
        v = f.with_name(f.stem + '.w960.avif')
        if not v.exists() or v.stat().st_mtime < f.stat().st_mtime:
            im.convert('RGB').resize((960, round(h * 960 / w)), Image.LANCZOS).save(v, 'AVIF', quality=74, speed=4, icc_profile=im.info.get('icc_profile'))
        e['set'] = f"{url(v)} 960w, {e['u']} {w}w"
    MEDIA[src] = e


def media_video(src, poster=None):
    """A short film: re-encoded where its bit rate is far above what the eye needs (same size, CRF 20), and given a poster."""
    if src in MEDIA: return
    f = PUB / src.lstrip('/'); use = f
    if shutil.which('ffmpeg'):
        small, skip = f.with_suffix('.web.mp4'), f.with_suffix('.web.skip')   # .skip: tried, not worth it (kept so it is not tried again)
        fresh = lambda x: x.exists() and x.stat().st_mtime >= f.stat().st_mtime
        if not fresh(small) and not fresh(skip):
            ff('-i', f, '-an', '-vf', "scale='min(1920,iw)':-2:flags=lanczos,format=yuv420p", '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow',
               '-crf', '20', '-movflags', '+faststart', small)
            if small.stat().st_size >= f.stat().st_size * .7: small.unlink(); skip.write_text('')
        if fresh(small): use = small
    e = dict(u=url(use))
    if shutil.which('ffmpeg'):
        # a card shows a film 440 px wide: an 880 px copy at 30 frames a second at most is sharp there on a 2× screen, a fraction of
        # the bytes (so it can be fetched ahead of the click) and a quarter of the decoding while the card and the map are moving
        # (a film of thousands of moving dots only grows when encoded again, and falls apart under a bit-rate cap: it keeps its own file)
        card, cskip = f.with_suffix('.card.mp4'), f.with_suffix('.card.skip')
        fresh = lambda x: x.exists() and x.stat().st_mtime >= f.stat().st_mtime
        if not fresh(card) and not fresh(cskip):
            ff('-i', f, '-an', '-vf', "scale='min(880,iw)':-2:flags=lanczos,format=yuv420p", '-fpsmax', '30', '-c:v', 'libx264', '-profile:v', 'high',
               '-preset', 'veryslow', '-crf', '23', '-movflags', '+faststart', card)
            if card.stat().st_size >= use.stat().st_size * .8: card.unlink(); cskip.write_text('')
        if fresh(card): e['card'] = url(card)
    e['kb'] = round((card if e.get('card') else use).stat().st_size / 1024)   # what a card downloads: the page fetches the small ones ahead
    if poster:
        pf = PUB / poster.lstrip('/'); im = Image.open(pf); e.update(w=im.width, h=im.height, lq=lqip(im), poster=url(pf))
        if im.width > 1000:   # the card's own still, as small as its film
            pc = pf.with_name(pf.stem + '.card.avif')
            if not (pc.exists() and pc.stat().st_mtime >= pf.stat().st_mtime):
                im.convert('RGB').resize((880, round(im.height * 880 / im.width)), Image.LANCZOS).save(pc, 'AVIF', quality=70, speed=4)
            e['posterCard'] = url(pc)
    elif shutil.which('ffmpeg'):   # no poster file of its own: its first frame gives the size and the preview (the film loads early anyway)
        tmp = EMEX / 'mine/.frame.png'; ff('-i', f, '-frames:v', '1', tmp); im = Image.open(tmp); e.update(w=im.width, h=im.height, lq=lqip(im)); tmp.unlink()
    MEDIA[src] = e


def media_vimeo(vid):
    """Vimeo's own still (oEmbed, its public embed API) as the poster; the player comes later."""
    key = 'vimeo:' + vid
    if key in MEDIA: return
    if vid not in VC:
        try:
            q = urllib.parse.quote(f'https://vimeo.com/{vid}', safe='')
            d = json.loads(fetch(f'https://vimeo.com/api/oembed.json?url={q}&width=960'))
            im = Image.open(io.BytesIO(fetch(d['thumbnail_url'])))
            VC[vid] = dict(thumb=d['thumbnail_url'], w=d['width'], h=d['height'], lq=lqip(im))
        except Exception as x:
            print('vimeo', vid, 'no still:', x); return
    MEDIA[key] = VC[vid]


def media_of(p):
    media_image(f"/emex/img/{p['slug']}.avif")
    for g in p.get('images', []):
        src = g.split('#')[0]
        if src.startswith('vimeo:'): media_vimeo(src[6:])
        elif src.endswith('.mp4'): media_video(src)
        else: media_image(src)
    v = p.get('video')
    if v and v.get('vimeo'): media_vimeo(v['vimeo'])
    elif v: media_video(v['src'], v.get('poster'))


CATEGORY_ORDER = ['Research', 'Product', 'Paradigm']
out = {'projects': [], 'spaces': {}}
basis = []     # per space: Vt (ncomp × 768), mean (768) → basis.bin
LX = np.load(EMEX / 'lexicon.npz') if (EMEX / 'lexicon.npz').exists() else None
lex = []       # per space: (n × (ncomp + 1)) → lexicon.bin
for p in P:
    assert p['category'] in CATEGORY_ORDER, (p['slug'], p['category'])
    media_of(p)
    assert set(p.get('keywords', [])) <= set((EMEX / 'mine/vocab.txt').read_text().splitlines()), (p['slug'], 'keywords come from mine/vocab.txt')
    out['projects'].append(dict(
        slug=p['slug'], title=p['title'], client=p['client'], discipline=p['category'], year=p['year'] or '',
        initiative=p.get('initiative', ''), by=p.get('by', ''), url=p.get('link', ''), linkLabel=p.get('linkLabel', ''), summary=p['summary'],
        body=p.get('body', []), keywords=p.get('keywords', []),
        placeholder=bool(p.get('placeholder')), chars=len(p['summary']) + sum(map(len, p.get('body', []))), thumb=thumb(p), thumbVideo=map_video(p['video']['src']) if p.get('thumbVideo') else None,
        gallery=[f"/emex/img/{p['slug']}.avif"] + p.get('images', []),
        credits=p.get('credits', []), funding=p.get('funding', ''), video=p.get('video'), hideStill=bool(p.get('hideStill'))))

KS = list(range(2, N))                     # k can go up to N − 1: the number of axes N projects can span
VQ = np.load(EMEX / 'mine/vocab.npz')   # our own search words (mine/vocab.txt, scripts/build_vocab.py)
assert [str(t) for t in VQ['terms']] == [l.strip() for l in (EMEX / 'mine/vocab.txt').read_text().splitlines() if l.strip()], 'mine/vocab.txt changed: run scripts/build_vocab.py'
VE = VQ['emb'].astype(np.float64)
for name in ['text', 'image', 'combined']:
    X = np.array(E[name], dtype=np.float64)
    mean = X.mean(0)
    U, S, Vt = np.linalg.svd(X - mean, full_matrices=False)
    ncomp = N - 1
    scores = (U * S)[:, :ncomp]
    var = (S ** 2)[:ncomp]
    evr = var / (S ** 2).sum()
    Vt = Vt[:ncomp].copy()
    for j in range(ncomp):
        if scores[np.argmax(np.abs(scores[:, j])), j] < 0:
            scores[:, j] *= -1
            Vt[j] *= -1
    um, prev = {}, None
    for k in KS:
        start = scores[:, :2] / (scores[:, 0].std() + 1e-9) * 2 if prev is None else prev * 2
        Y = umap_layout(scores[:, :k], start, epochs=500 if prev is None else 220)
        Y = (Y - Y.mean(0)) / Y.std(0)
        if prev is not None:
            Y = align(Y, prev)
        prev = Y
        um[k] = np.round(Y, 4).tolist()
    out['spaces'][name] = dict(
        scores=np.round(scores, 5).tolist(), evr=np.round(evr, 5).tolist(), cos=np.round(X @ X.T, 4).tolist(), umap=um,
        vocab_a=np.round(VE @ Vt.T, 5).tolist(), vocab_c=np.round(VE @ mean, 5).tolist())
    basis += [Vt.astype('<f4').ravel(), mean.astype('<f4')]
    if LX is not None:
        L = LX['emb'].astype(np.float64)
        lex.append(np.hstack([L @ Vt.T, (L @ mean)[:, None]]))
    print(name, 'variance in first 8 axes:', f'{evr[:8].sum():.0%}')
out['vocab'] = [str(t) for t in VQ['terms']]
out['media'] = MEDIA
VIMEO_CACHE.write_text(json.dumps(VC, indent=1))

SLUGS = [p['slug'] for p in out['projects']]
TAKEN = {'', 'about', 'emex', 'tools', 'office', 'rnd', 'convergence-design', 'interaction-convergence', 'assets', 'data', 'fonts', 'images'}
assert len(set(SLUGS)) == len(SLUGS) and not TAKEN & set(SLUGS), 'slugs must be unique and not collide with other routes'
assert all(re.fullmatch(r'[a-z0-9-]+', s) for s in SLUGS), 'slugs are used as addresses: a-z, 0-9 and - only'

(EMEX / 'mine/data.json').write_text(json.dumps(out, ensure_ascii=False))
(WEB / 'emex-slugs.json').write_text(json.dumps(SLUGS, indent=1))
js = json.dumps(out, ensure_ascii=False).replace('</', '<\\/')
files = {'basis.bin': np.concatenate(basis).tobytes()}
if LX is not None:
    A = np.stack(lex, 1)                                   # n × spaces × (ncomp + 1)
    scale = np.abs(A).max(0) / 127 + 1e-12                 # per space and axis
    Q = np.round(A / scale).astype(np.int8)
    text = '\n'.join(str(t).lower() for t in LX['terms']).encode()
    files['lexicon.bin'] = b'LEX1' + struct.pack('<4I', len(Q), Q.shape[1], Q.shape[2], len(text)) + scale.astype('<f4').tobytes() + text + Q.tobytes()
else:
    print('no emex/lexicon.npz (run scripts/build_lexicon.py): single words outside the word list will need the model')
    (WEB / 'public/emex/lexicon.bin').unlink(missing_ok=True)   # one made for other projects would place words wrongly
for f, b in files.items():
    (WEB / 'public/emex' / f).write_bytes(b)
    print(f, f'{len(b) / 1e6:.2f} MB')
asset_v = hashlib.sha1(b''.join(files.values())).hexdigest()[:10]   # a rebuilt file is never taken from a cache
page = WEB / 'public/emex/index.html'
html = (EMEX / 'template.html').read_text().replace('__DATA__', js).replace('__ASSET_V__', asset_v)
for font in sorted(set(re.findall(r'/fonts/[\w.-]+\.woff2', html))):   # fonts are cached for good too (see web/next.config.ts)
    if (PUB / font.lstrip('/')).exists(): html = html.replace(f'{font}"', f'{url(PUB / font.lstrip("/"))}"')
page.write_text(html)
print(N, 'projects ->', page.relative_to(EMEX.parent), f'{page.stat().st_size / 1e6:.2f} MB')
