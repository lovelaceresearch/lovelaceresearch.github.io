#!/usr/bin/env python3
"""Builds the main page: home/index.html -> web/public/home/index.html.

    python3 home/build.py

- Each `__IMG:<name>|<sizes>[|eager]__` becomes an <img> with its size, both AVIF widths and its average colour, read from
  web/public/home/img/manifest.json (the pictures are made with the encoder of /tools/avif: <name>.avif and <name>.sm.avif).
- Pretendard is cut down to the letters the page uses (from the copy in web/public/tools/opening/fonts), and the wordmark's
  ABC Favorit Hangul Medium to the letters of "Lovelace" (from ~/Library/Fonts, when it is there). Needs fonttools + brotli.
"""
import hashlib
import json
import re
import string
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'web/public/home'
html = (ROOT / 'home/index.html').read_text()
M = json.loads((OUT / 'img/manifest.json').read_text())


def img(m):
    name, sizes, *rest = m.group(1).split('|')
    d = M[name]
    v = hashlib.sha1((OUT / f'img/{name}.avif').read_bytes()).hexdigest()[:8]
    eager = 'eager' in rest
    return (f'<img src="/home/img/{name}.avif?v={v}" srcset="/home/img/{name}.sm.avif?v={v} {d["sw"]}w, /home/img/{name}.avif?v={v} {d["w"]}w" '
            f'sizes="{sizes}" width="{d["w"]}" height="{d["h"]}" alt="" style="background:{d["color"]}" '
            + ('fetchpriority="high"' if eager else 'loading="lazy"') + ' decoding="async">')


html = re.sub(r'__IMG:([^_]+?)__', img, html)


def cut(src, dst, text):
    opt = subset.Options(flavor='woff2', layout_features=['*'], notdef_outline=True, name_IDs=[1, 2], drop_tables=['DSIG'])
    font = TTFont(src)
    s = subset.Subsetter(opt)
    s.populate(text=text)
    s.subset(font)
    dst.parent.mkdir(parents=True, exist_ok=True)
    subset.save_font(font, str(dst), opt)


words = re.sub(r'<(script|style)[\s\S]*?</\1>|<[^>]+>', ' ', html)
cut(ROOT / 'web/public/tools/opening/fonts/PretendardVariable.woff2', OUT / 'fonts/Pretendard.subset.woff2',
    ''.join(sorted(set(words) | set(string.ascii_letters + string.digits + string.punctuation + ' ‘’“”—–·…↗①②③'))))
medium = Path.home() / 'Library/Fonts/ABCFavoritHangul-Medium.otf'
if medium.exists():
    cut(medium, OUT / 'fonts/Favorit-Medium.wordmark.woff2', 'Lovelace')
else:
    print('no ABCFavoritHangul-Medium.otf in ~/Library/Fonts: keeping the wordmark font that is already there')

fonts = sorted((OUT / 'fonts').glob('*.woff2'))
html = html.replace('__FONT_V__', hashlib.sha1(b''.join(f.read_bytes() for f in fonts)).hexdigest()[:8])
(OUT / 'index.html').write_text(html)
print(f'web/public/home/index.html {len(html) / 1024:.1f} KB · ' + ' · '.join(f'{f.name} {f.stat().st_size / 1024:.1f} KB' for f in fonts))
