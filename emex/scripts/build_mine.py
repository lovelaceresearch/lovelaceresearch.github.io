#!/usr/bin/env python3
"""Build the site from our own projects: mine/projects.json + mine/embeddings.json -> mine/data.json,
web/public/emex/index.html, web/public/emex/thumb/*.avif (atlas + stills) and web/emex-slugs.json.
Run from anywhere:  python3 emex/scripts/build_mine.py

Outputs:
  web/public/emex/index.html         lean main page (single combined space, compact JSON, preloaded atlas)
  web/public/emex/thumb/atlas.avif   packed 3:4 thumbnail atlas for WebGL2 + 2D canvas (1 immutable fetch)
  web/public/emex/thumb/<slug>.avif  per-project 3:4 AVIF thumbnails for cards/tables/axes (immutable)
  web/public/emex/basis.bin          combined space PCA axes (ncomp x 768) + mean (768), float32
  web/public/emex/lexicon.bin        ~29k English words projected onto combined PCA axes, int8
"""
import base64, hashlib, io, json, math, re, shutil, struct, subprocess, urllib.parse, urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

EMEX = Path(__file__).resolve().parents[1]
WEB = EMEX.parent / 'web'
PUB = WEB / 'public'
THUMBS = PUB / 'emex/thumb'
THUMBS.mkdir(parents=True, exist_ok=True)

P = json.loads((EMEX / 'mine/projects.json').read_text())
E = json.loads((EMEX / 'mine/embeddings.json').read_text())
N = len(P)
assert E['slugs'] == [p['slug'] for p in P], 'embeddings are for a different list of projects: run them again'

TW, TH = 360, 480   # 3:4 thumbnail tile dimensions (a phone at 3x shows a tile at up to ~180 x 240 points, and a card is larger)
MEDIA = {}
VIMEO_CACHE = EMEX / 'mine/vimeo.json'
VC = json.loads(VIMEO_CACHE.read_text()) if VIMEO_CACHE.exists() else {}
UA = {'User-Agent': 'Mozilla/5.0 (compatible; site-build)'}


def fetch(u):
    try: return urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=20).read()
    except Exception: return subprocess.run(['curl', '-sfL', '-A', UA['User-Agent'], u], check=True, capture_output=True, timeout=30).stdout


def ver(f):
    return hashlib.sha1(f.read_bytes()).hexdigest()[:10]


def url(f):
    return f"/{f.relative_to(PUB)}?v={ver(f)}"


def ff(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *map(str, args)], check=True)


def crop34(im):
    im = im.convert('RGB')
    cw = min(im.width, im.height * 3 // 4)
    im = im.crop(((im.width - cw) // 2, 0, (im.width + cw) // 2, im.height))
    return im.resize((TW, TH), Image.LANCZOS)


def build_thumb(p):
    still = PUB / p['video']['poster'].lstrip('/') if p.get('thumbVideo') else PUB / f"emex/img/{p['slug']}.avif"
    dst = THUMBS / f"{p['slug']}.avif"
    im = None
    if not dst.exists() or dst.stat().st_mtime < still.stat().st_mtime:
        im = crop34(Image.open(still))
        im.save(dst, 'AVIF', quality=82, speed=4)
    return dst, (im if im is not None else Image.open(dst).convert('RGB'))


def build_atlas(tiles):
    cols = math.ceil(math.sqrt(len(tiles)))
    rows = math.ceil(len(tiles) / cols)
    sheet = Image.new('RGB', (cols * TW, rows * TH))
    for i, im in enumerate(tiles):
        sheet.paste(im.resize((TW, TH), Image.LANCZOS) if im.size != (TW, TH) else im, ((i % cols) * TW, (i // cols) * TH))
    dst = THUMBS / 'atlas.avif'
    # Rewrite only when content changes so mtime/hash stay stable
    buf = io.BytesIO()
    sheet.save(buf, 'AVIF', quality=74, speed=4)
    raw = buf.getvalue()
    if not dst.exists() or dst.read_bytes() != raw:
        dst.write_bytes(raw)
    # the same grid at 30 x 40 per tile, inlined in the page as WebP: the first frame shows every picture without a request
    LTW, LTH = 30, 40
    lq = io.BytesIO(); sheet.resize((cols * LTW, rows * LTH), Image.LANCZOS).save(lq, 'WEBP', quality=60, method=6)
    return dict(u=url(dst), cols=cols, rows=rows, tw=TW, th=TH, ltw=LTW, lth=LTH,
                lq='data:image/webp;base64,' + base64.b64encode(lq.getvalue()).decode())


def build_person_photo(name):
    src = PUB / f'images/contributors/{name}.jpg'
    dst = THUMBS / f'{name}.avif'
    if not dst.exists() or (src.exists() and dst.stat().st_mtime < src.stat().st_mtime):
        im = Image.open(src).convert('RGB')
        s = min(im.width, im.height)
        im = im.crop(((im.width - s) // 2, (im.height - s) // 2, (im.width + s) // 2, (im.height + s) // 2))
        im.resize((128, 128), Image.LANCZOS).save(dst, 'AVIF', quality=72, speed=4)
    return url(dst)


def lqip_raw(im):
    """Compact 16 px wide WebP base64 + height; SVG blur wrapper is expanded lazily in JS."""
    im = im.convert('RGB'); w = 16; h = max(1, round(im.height * w / im.width))
    b = io.BytesIO(); im.resize((w, h), Image.LANCZOS).save(b, 'WEBP', quality=45)
    return base64.b64encode(b.getvalue()).decode(), h


def unpack_lqip(entry):
    """Strip duplicated SVG wrapper from cached vimeo.json entries if present."""
    lq = entry.get('lq', '')
    if lq.startswith('data:image/svg+xml,'):
        dec = urllib.parse.unquote(lq)
        m_b64 = re.search(r'data:image/webp;base64,([A-Za-z0-9+/=]+)', dec)
        m_vb = re.search(r"viewBox='0 0 16 (\d+)'", dec)
        if m_b64 and m_vb:
            return dict(thumb=entry['thumb'], w=entry['w'], h=entry['h'], lq=m_b64.group(1), lqh=int(m_vb.group(1)))
    return entry


def umap_layout(X, init, n_neighbors=8, a=0.992, b=1.112, epochs=500):
    """UMAP graph and loss, full-batch from a given start (a, b: min_dist 0.3)."""
    n = len(X)
    D = np.linalg.norm(X[:, None] - X[None], axis=2)
    k = min(n_neighbors, n - 1)
    W = np.zeros((n, n))
    log2k = np.log2(k)
    for i in range(n):
        nb = np.argsort(D[i])[1:k + 1]
        d = D[i, nb]
        rho, lo, hi = d.min(), 1e-6, 1e3
        dr = np.maximum(d - rho, 0)
        for _ in range(64):
            s = (lo + hi) * 0.5
            if np.exp(-dr / s).sum() > log2k: hi = s
            else: lo = s
        W[i, nb] = np.exp(-dr / s)
    W = W + W.T - W * W.T
    Y = init.copy()
    eye = np.eye(n)
    push_scale = 2 * b * (2 * k / n)
    for t in range(epochs):
        diff = Y[:, None] - Y[None]
        d2 = (diff * diff).sum(2) + eye
        q = 1.0 / (1.0 + a * d2 ** b)
        coef = (-2 * a * b * d2 ** (b - 1) * W + push_scale / (d2 + 1e-3) * (1 - W)) * q
        np.fill_diagonal(coef, 0)
        grad = (coef[:, :, None] * diff).sum(1)
        Y += 0.12 * (1 - t / epochs) * np.clip(grad, -4, 4)
    return Y


def align(Y, ref):
    U, _, Vt = np.linalg.svd(Y.T @ ref)
    return Y @ (U @ Vt)


def map_video(src):
    full = PUB / src.lstrip('/'); small = full.with_suffix('.map.mp4')
    if not small.exists() or small.stat().st_mtime < full.stat().st_mtime:
        if not shutil.which('ffmpeg'):
            print('no ffmpeg: the map plays the full film', src); return src
        ff('-i', full, '-an', '-vf',
           "crop='min(iw,ih*3/4)':'min(ih,iw*4/3)',scale=300:400:flags=lanczos,format=yuv420p",   # a map tile is at most 180 x 240 px on screen
           '-fpsmax', '30', '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryslow', '-crf', '26', '-movflags', '+faststart', small)
    return url(small)


def media_image(src):
    if src in MEDIA: return
    f = PUB / src.lstrip('/'); im = Image.open(f); w, h = im.size
    lq, lqh = lqip_raw(im)
    e = dict(w=w, h=h, lq=lq, lqh=lqh, u=url(f))
    if f.suffix == '.avif' and w > 1150:
        v = f.with_name(f.stem + '.w960.avif')
        if not v.exists() or v.stat().st_mtime < f.stat().st_mtime:
            im.convert('RGB').resize((960, round(h * 960 / w)), Image.LANCZOS).save(v, 'AVIF', quality=74, speed=4, icc_profile=im.info.get('icc_profile'))
        e['set'] = f"{url(v)} 960w, {e['u']} {w}w"
    MEDIA[src] = e


def media_video(src, poster=None):
    if src in MEDIA: return
    f = PUB / src.lstrip('/'); use = f
    if shutil.which('ffmpeg'):
        small, skip = f.with_suffix('.web.mp4'), f.with_suffix('.web.skip')
        fresh = lambda x: x.exists() and x.stat().st_mtime >= f.stat().st_mtime
        if not fresh(small) and not fresh(skip):
            ff('-i', f, '-an', '-vf', "scale='min(1920,iw)':-2:flags=lanczos,format=yuv420p", '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow',
               '-crf', '20', '-movflags', '+faststart', small)
            if small.stat().st_size >= f.stat().st_size * .7: small.unlink(); skip.write_text('')
        if fresh(small): use = small
    e = dict(u=url(use))
    if shutil.which('ffmpeg'):
        card, cskip = f.with_suffix('.card.mp4'), f.with_suffix('.card.skip')
        fresh = lambda x: x.exists() and x.stat().st_mtime >= f.stat().st_mtime
        if not fresh(card) and not fresh(cskip):
            ff('-i', f, '-an', '-vf', "scale='min(880,iw)':-2:flags=lanczos,format=yuv420p", '-fpsmax', '30', '-c:v', 'libx264', '-profile:v', 'high',
               '-preset', 'veryslow', '-crf', '23', '-movflags', '+faststart', card)
            if card.stat().st_size >= use.stat().st_size * .8: card.unlink(); cskip.write_text('')
        if fresh(card): e['card'] = url(card)
    e['kb'] = round((card if e.get('card') else use).stat().st_size / 1024)
    if poster:
        pf = PUB / poster.lstrip('/'); im = Image.open(pf); lq, lqh = lqip_raw(im)
        e.update(w=im.width, h=im.height, lq=lq, lqh=lqh, poster=url(pf))
        if im.width > 1000:
            pc = pf.with_name(pf.stem + '.card.avif')
            if not (pc.exists() and pc.stat().st_mtime >= pf.stat().st_mtime):
                im.convert('RGB').resize((880, round(im.height * 880 / im.width)), Image.LANCZOS).save(pc, 'AVIF', quality=70, speed=4)
            e['posterCard'] = url(pc)
    elif shutil.which('ffmpeg'):
        tmp = EMEX / 'mine/.frame.png'; ff('-i', f, '-frames:v', '1', tmp); im = Image.open(tmp); lq, lqh = lqip_raw(im)
        e.update(w=im.width, h=im.height, lq=lq, lqh=lqh); tmp.unlink()
    MEDIA[src] = e


def media_vimeo(vid):
    key = 'vimeo:' + vid
    if key in MEDIA: return
    if vid not in VC:
        try:
            q = urllib.parse.quote(f'https://vimeo.com/{vid}', safe='')
            d = json.loads(fetch(f'https://vimeo.com/api/oembed.json?url={q}&width=960'))
            im = Image.open(io.BytesIO(fetch(d['thumbnail_url'])))
            lq, lqh = lqip_raw(im)
            VC[vid] = dict(thumb=d['thumbnail_url'], w=d['width'], h=d['height'], lq=lq, lqh=lqh)
        except Exception as x:
            print('vimeo', vid, 'no still:', x); return
    MEDIA[key] = unpack_lqip(VC[vid])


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
vocab_lines = [l.strip() for l in (EMEX / 'mine/vocab.txt').read_text().splitlines() if l.strip()]
vocab_set = set(vocab_lines)
projects, tiles = [], []
for p in P:
    assert p['category'] in CATEGORY_ORDER, (p['slug'], p['category'])
    media_of(p)
    assert set(p.get('keywords', [])) <= vocab_set, (p['slug'], 'keywords come from mine/vocab.txt')
    tfile, tim = build_thumb(p)
    tiles.append(tim)
    entry = dict(
        slug=p['slug'], title=p['title'], discipline=p['category'],
        summary=p['summary'], thumb=url(tfile),
        gallery=[f"/emex/img/{p['slug']}.avif"] + p.get('images', []))
    # Omit empty optional fields to keep JSON payload lean
    if p.get('year'): entry['year'] = p['year']
    if p.get('initiative'): entry['initiative'] = p['initiative']
    if p.get('by'): entry['by'] = p['by']
    if p.get('link'): entry['url'] = p['link']
    if p.get('linkLabel'): entry['linkLabel'] = p['linkLabel']
    if p.get('body'): entry['body'] = p['body']
    if p.get('keywords'): entry['keywords'] = p['keywords']
    if p.get('placeholder'): entry['placeholder'] = True
    if p.get('thumbVideo'): entry['thumbVideo'] = map_video(p['video']['src'])
    if p.get('credits'): entry['credits'] = p['credits']
    if p.get('funding'): entry['funding'] = p['funding']
    if p.get('video'): entry['video'] = p['video']
    if p.get('hideStill'): entry['hideStill'] = True
    projects.append(entry)

atlas = build_atlas(tiles)
photos = dict(chanwoo=build_person_photo('chanwoo'), aida=build_person_photo('aida'))

KS = list(range(2, N))
VQ = np.load(EMEX / 'mine/vocab.npz')
assert [str(t) for t in VQ['terms']] == vocab_lines, 'mine/vocab.txt changed: run scripts/build_vocab.py'
VE = VQ['emb'].astype(np.float64)

# Single active space ('combined'): removes 2/3 of dead space data, basis.bin and lexicon.bin
X = np.array(E['combined'], dtype=np.float64)
mean = X.mean(0)
U, S_vals, Vt = np.linalg.svd(X - mean, full_matrices=False)
ncomp = N - 1
scores = (U * S_vals)[:, :ncomp]
var = (S_vals ** 2)[:ncomp]
evr = var / (S_vals ** 2).sum()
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

vocab_a = VE @ Vt.T
vocab_c = VE @ mean

# Precompute refSpread (median pairwise RMS projection spread across vocab) once at build time
P_v = vocab_a @ scores.T
P_v -= P_v.mean(1, keepdims=True)
nv = len(P_v)
iu, ju = np.triu_indices(nv, 1)
pair_rms = np.sqrt(((P_v[iu] - P_v[ju]) ** 2).mean(1))
pair_rms.sort()
ref_spread = float(pair_rms[len(pair_rms) >> 1])

print('combined variance in first 8 axes:', f'{evr[:8].sum():.0%}')

out = dict(
    projects=projects,
    atlas=atlas,
    photos=photos,
    scores=np.round(scores, 5).tolist(),
    evr=np.round(evr, 5).tolist(),
    umap=um,
    vocab=[str(t) for t in VQ['terms']],
    vocab_a=np.round(vocab_a, 5).tolist(),
    vocab_c=np.round(vocab_c, 5).tolist(),
    refSpread=round(ref_spread, 8),
    media=MEDIA,
)

SLUGS = [p['slug'] for p in projects]
TAKEN = {'', 'about', 'emex', 'space', 'home', 'tools', 'office', 'rnd', 'convergence-design', 'interaction-convergence', 'assets', 'data', 'fonts', 'images'}
assert len(set(SLUGS)) == len(SLUGS) and not TAKEN & set(SLUGS), 'slugs must be unique and not collide with other routes'
assert all(re.fullmatch(r'[a-z0-9-]+', s) for s in SLUGS), 'slugs are used as addresses: a-z, 0-9 and - only'

# Update vimeo cache if newly fetched
VIMEO_CACHE.write_text(json.dumps(VC, indent=1))
(EMEX / 'mine/data.json').write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':')))
(WEB / 'emex-slugs.json').write_text(json.dumps(SLUGS, indent=1))

files = {'basis.bin': np.concatenate([Vt.astype('<f4').ravel(), mean.astype('<f4')]).tobytes()}
LX = np.load(EMEX / 'lexicon.npz') if (EMEX / 'lexicon.npz').exists() else None
if LX is not None:
    L = LX['emb'].astype(np.float64)
    A = np.hstack([L @ Vt.T, (L @ mean)[:, None]])    # n x (ncomp + 1)
    scale = np.abs(A).max(0) / 127 + 1e-12             # per axis
    Q = np.round(A / scale).astype(np.int8)
    terms_lower = [str(t).lower() for t in LX['terms']]
    assert all('\n' not in t for t in terms_lower), 'lexicon terms must not contain newlines'
    text = '\n'.join(terms_lower).encode()
    files['lexicon.bin'] = b'LEX1' + struct.pack('<4I', len(Q), 1, Q.shape[1], len(text)) + scale.astype('<f4').tobytes() + text + Q.tobytes()
else:
    print('no emex/lexicon.npz (run scripts/build_lexicon.py): single words outside the word list will need the model')
    (PUB / 'emex/lexicon.bin').unlink(missing_ok=True)

for f, b in files.items():
    (PUB / 'emex' / f).write_bytes(b)
    print(f, f'{len(b) / 1e6:.2f} MB')

asset_v = hashlib.sha1(b''.join(files.values())).hexdigest()[:10]
js = json.dumps(out, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
page = PUB / 'emex/index.html'
html = (EMEX / 'template.html').read_text()
html = html.replace('__ASSET_V__', asset_v).replace('__ATLAS_URL__', atlas['u'])
for font in sorted(set(re.findall(r'/fonts/[\w.-]+\.woff2', html))):
    if (PUB / font.lstrip('/')).exists():
        html = html.replace(f'{font}"', f'{url(PUB / font.lstrip("/"))}"')

# Minify inline CSS & JS for production index.html (template.html stays readable)
def minify_css(m):
    s = re.sub(r'/\*[\s\S]*?\*/', '', m.group(1))
    s = re.sub(r'\s*\n\s*', '', s)
    s = re.sub(r'\s*([{}:;,])\s*', r'\1', s)
    return '<style>' + s.replace(';}', '}') + '</style>'

html = re.sub(r'<style>([\s\S]*?)</style>', minify_css, html, count=1)

terser = WEB / 'node_modules/next/dist/compiled/terser/bundle.min.js'
if shutil.which('node') and terser.exists():
    m_js = re.search(r'<script>([\s\S]*?)</script>\s*</body>', html)
    if m_js:
        code = m_js.group(1)
        proc = subprocess.run(
            ['node', '-e', f"const T=require({json.dumps(str(terser))});const fs=require('fs');const src=fs.readFileSync(0,'utf8');T.minify(src,{{compress:{{passes:3,toplevel:true}},mangle:{{toplevel:true}}}}).then(r=>{{if(r.error)throw r.error;process.stdout.write(r.code);}});"],
            input=code.encode(), capture_output=True, check=True)
        html = html[:m_js.start(1)] + proc.stdout.decode() + html[m_js.end(1):]

html = html.replace('__DATA__', js)
page.write_text(html)
print(N, 'projects ->', page.relative_to(EMEX.parent), f'{page.stat().st_size / 1e3:.1f} KB (atlas {Path(PUB / atlas["u"].split("?")[0].lstrip("/")).stat().st_size / 1e3:.1f} KB)')
