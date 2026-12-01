# emex — embedding explorer

An interactive project-index explorer: every project (text + images) from
[modemworks.com/projects](https://modemworks.com/projects/) is embedded with
[EmbeddingGemma 2](https://huggingface.co/google/embeddinggemma-2), and the
resulting 768-d vectors are explored through automatically discovered (PCA) axes.

The built page is [`web/public/emex/index.html`](../web/public/emex/index.html): the main page of
`lovelace-research.com`. Each project also has its own address, `/<slug>` (see `web/next.config.ts` and
`web/emex-slugs.json`). Preview it locally with `python3 scripts/serve.py`. It is fully self-contained (data + thumbnails inlined), so it also opens
straight in a browser.

Earlier versions are kept in `archive/` (not published): `v1-7be664f` and `v2-85873b8`, named after the
chanulee/emex commit they came from. Before replacing the published page with a new release, copy the
current one into a new folder there.

## Views
- **3D** — drag rotates (Shift+drag pans) · scroll rotates the Z axis into the next axis (PC3 → PC4 → …) ·
  Shift+scroll does the same for Y · Ctrl+scroll / pinch zooms · ▶ Tour = grand tour through the first k axes ·
  the next axis (W) can be shown as thumbnail size or opacity.
- **2D** — drag pans · vertical scroll rotates Y into the next axis, horizontal/Shift+scroll rotates X ·
  pinch / Ctrl+scroll zooms at the cursor (thumbnails grow as you zoom in).
- **UMAP** — UMAP of the first k PCs; scroll changes k and the layouts morph (Procrustes-aligned; a k chosen here, by scroll, keys or chart, applies to UMAP only) · drag / zoom as in 2D.
- **Parallel** — parallel coordinates over the first k axes.
- **Axes** — each axis with its projects at both ends and its best word-list matches.

**Axis labels** — `PC 번호` or `단어 병기`: each axis is shown with the word-list terms whose project ranking
correlates best with that axis (only when |corr| ≥ 0.4).

**Search axes** — type a word/sentence (or `A vs B`): the query embedding projected into the PC space becomes an
axis (X/Y/Z), and the side panel ranks all projects along it.
- Any of ~29 000 English words is exact and instant on every computer: `scripts/build_lexicon.py` embeds them once with
  the same q4 model the page uses, and `build_mine.py` projects them onto the axes into `web/public/emex/lexicon.bin`
  (int8, fetched when the page is idle or the search box is first focused).
- A phrase shows at once as the mean of its words; where the browser has WebGPU, EmbeddingGemma 2 (q4) then reads the
  whole phrase in a Web Worker (never blocking the animation) and the axis glides to the exact result. Words outside
  the lexicon need the model (WebGPU). A returning visitor whose browser has the model cached gets it warmed in the
  background.
- The PCA basis (`basis.bin`) is also a separate, lazily fetched file; the page itself carries only what the first
  frame needs.

**Pin** — pinning a search axis makes it the first axis and re-runs PCA on what remains orthogonal to it
(PC′ axes, computed in the browser). Up to 3 pins; unpinning returns to the original PCs.

Clicking a project links its nearest neighbours, computed with the first **k** axes
(k = 32 equals the full 768-d distance, since 33 projects span at most 32 dimensions),
in the Text, Image and Overall spaces.

## GPU layer
In the map views (3D, 2D, UMAP) a WebGL 2 canvas draws the picture: the 2D canvas's lines and labels as a texture underneath,
every thumbnail (frame, picture, pass-by reveal, title, ring) in one instanced draw, then the link badges. It also frosts the bars
over the map itself (downsampled Gaussian with mirrored edges, the box's own outline and opacity) instead of `backdrop-filter`;
boxes whose backdrop is not just the map (a fading parent, the tooltip, the word list's fog) stay with CSS.
`?nogl` turns the GPU layer off (the 2D canvas draws everything, as before); `?noglass` keeps it but leaves the frosting to CSS.
The film that is a project's thumbnail plays on the map from a 420 × 560 copy (`*.map.mp4`, made by `build_mine.py` with ffmpeg),
redrawn once per film frame rather than once per screen refresh.

## Loading pictures and films
`build_mine.py` indexes every picture and film (`media` in the page data): its size (so its space is held and nothing jumps), a
16 px blurred preview (shown from the first frame), a 960 px AVIF copy of anything wider than 1150 px (`srcset`: a card takes it,
the project page the full one), a CRF 20 re-encode of a film whose bit rate is far above what shows (used only when it saves 30 %+),
Vimeo's own still (oEmbed; cached in `mine/vimeo.json`), and a content-hashed address (`?v=`). On the page, things load a screen
and a half before they are scrolled to, are decoded off-screen, and come into focus only if they arrive in view; Vimeo players
load one at a time, never while the map, the card or the page is moving, and fade in over their still once they play. Pointing
at a project on the map fetches the first pictures of its card.

A card plays a film from an 880 px copy at 30 frames a second at most (`*.card.mp4`; used only when it is 20 %+ smaller, else a
`.card.skip` marks it as tried), a fraction of the bytes and of the decoding. The films of every card are fetched ahead of the click,
whole and into memory: the one pointed at at once, the rest (with every card's cover and still) one at a time once the page is idle,
small ones first; not on a slow or data-saving connection. In a card a film starts once the card has arrived (its still is there
from the first frame), and nothing comes into focus with a blur while the card is still moving. On Vercel, `web/next.config.ts` lets browsers and the CDN keep
every versioned file for a year (`immutable`). Try a slow connection locally with
`THROTTLE_KBPS=400 LATENCY_MS=150 python3 emex/scripts/serve.py 8770`.

## Embedding spaces
| Space | Input |
|---|---|
| Text | `title: {title} \| text: {description}` |
| Image | mean of per-image embeddings (page images + thumbnail; video thumbnails → 3 frames) |
| Overall (default) | one interleaved input: full text + first 2 images (in practice closer to Text: pairwise-similarity corr 0.62 vs Image 0.32) |

## Our own projects
The published page is now built from our projects, not the Modem stand-ins described elsewhere in this file:
edit `mine/projects.json` (images in `web/public/emex/img/<slug>.avif`), then `python3 scripts/build_mine.py`.
`build_mine.py` also writes `basis.bin` and, when `lexicon.npz` exists (it is not in git: run `python3 scripts/build_lexicon.py`
once, a few minutes on a CPU), `lexicon.bin`.
If a title, text or image changes, `mine/embeddings.json` has to be computed again (see the notes at the top of
`scripts/build_mine.py`). Running `build_data.py` would put the Modem data back on the page.

### Films as covers
`thumbVideo` makes a project's film its thumbnail on the map and the cover of its card and page; its poster is then the still.
`images/<slug>.avif` is shown as one more picture under it, unless `hideStill` is set (it only repeats the film).

### Search words
The words the search box lists (in this order) are in `mine/vocab.txt`; after changing them run `python3 scripts/build_vocab.py`,
then the build. The examples that rotate in the empty box are `HINTS` in `template.html`, taken from the same list.

### Keywords
Two or three per project (`keywords` in `mine/projects.json`), shown as pills under the summary. They come from
`mine/vocab.txt` (the build checks), so each is also a word the map can be searched by.

### Body text
`summary` (under 420 characters) is what a card and a page open with. `body` is the longer text: a list of paragraphs, where a
line starting `## ` is a subheading. The card shows its first part under the picture; the page reads the first part under the
summary and spreads the others between the pictures. Embeddings read the summary and the whole body, so more real text gives
better neighbours. The owner’s own writing is carried over as it is; other authors’ texts (case studies, press) are rewritten
from their facts, not copied.

### Credits
Written the way [Modem](https://modemworks.com/projects/digital-doubles/) writes them: one `Role: Names` line per role in
`credits` in `mine/projects.json`, shown on the fact sheet and at the end of the project page.
- Order: `Partner`, `Host`, then who did the work (`Research`, `Design`, `Team` …), then `Visuals` / `Images & films` /
  `Photography`, then `Text`; event details (`Venue`, `Dates`) last.
- Two names are joined with `&`, more with commas and a final `&`. One person’s affiliation goes in brackets; one shared by
  the whole team is an `Affiliation` line.
- `link` is the project’s outside page (or one of our tools, `/tools/<name>`), `linkLabel` the words on the card’s button
  for it. Films are shown on the card, so they get no button.
- Our own name is `Lovelace`, not the full company name.
- A partner or client is a `Partner` line (the old `client` field stays empty).
- Only what is known: no line is better than a guessed one.

## Rebuild (original Modem pipeline)
```bash
pip install "sentence-transformers[image]>=6.1" torch torchvision umap-learn pillow
# 1. scrape → raw/projects.html, raw/pages/*.html, then
python3 scripts/extract.py raw projects.json
# 2. download images to raw/img/ (see projects.json), extract mp4 frames with ffmpeg
python3 scripts/embed.py        # → embeddings.npz (cached per item in raw/cache.pkl)
python3 scripts/build_data.py   # PCA + UMAP → data.json, ../web/public/emex/index.html (from template.html)
```

Project texts and images © Modem Works B.V. — for private research/prototyping only.
