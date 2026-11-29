# emex — embedding explorer

An interactive project-index explorer: every project (text + images) from
[modemworks.com/projects](https://modemworks.com/projects/) is embedded with
[EmbeddingGemma 2](https://huggingface.co/google/embeddinggemma-2), and the
resulting 768-d vectors are explored through automatically discovered (PCA) axes.

The built page is [`web/public/emex/index.html`](../web/public/emex/index.html), published at
`lovelace-research.com/emex`. It is fully self-contained (data + thumbnails inlined), so it also opens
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
- **UMAP** — UMAP of the first k PCs; scroll changes k and the layouts morph (Procrustes-aligned) · drag / zoom as in 2D.
- **Parallel** — parallel coordinates over the first k axes.
- **Axes** — each axis with its projects at both ends and its best word-list matches.

**Axis labels** — `PC 번호` or `단어 병기`: each axis is shown with the word-list terms whose project ranking
correlates best with that axis (only when |corr| ≥ 0.4).

**Search axes** — type a word/sentence (or `A vs B`): the query embedding projected into the PC space becomes an
axis (X/Y/Z), and the side panel ranks all projects along it. Word-list terms (228, precomputed) work anywhere;
free text runs EmbeddingGemma 2 (q4) in the browser and needs WebGPU.

**Pin** — pinning a search axis makes it the first axis and re-runs PCA on what remains orthogonal to it
(PC′ axes, computed in the browser). Up to 3 pins; unpinning returns to the original PCs.

Clicking a project links its nearest neighbours, computed with the first **k** axes
(k = 32 equals the full 768-d distance, since 33 projects span at most 32 dimensions),
in the Text, Image and Overall spaces.

## Embedding spaces
| Space | Input |
|---|---|
| Text | `title: {title} \| text: {description}` |
| Image | mean of per-image embeddings (page images + thumbnail; video thumbnails → 3 frames) |
| Overall (default) | one interleaved input: full text + first 2 images (in practice closer to Text: pairwise-similarity corr 0.62 vs Image 0.32) |

## Rebuild
```bash
pip install "sentence-transformers[image]>=6.1" torch torchvision umap-learn pillow
# 1. scrape → raw/projects.html, raw/pages/*.html, then
python3 scripts/extract.py raw projects.json
# 2. download images to raw/img/ (see projects.json), extract mp4 frames with ffmpeg
python3 scripts/embed.py        # → embeddings.npz (cached per item in raw/cache.pkl)
python3 scripts/build_data.py   # PCA + UMAP → data.json, ../web/public/emex/index.html (from template.html)
```

Project texts and images © Modem Works B.V. — for private research/prototyping only.
