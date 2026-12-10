# Lovelace Research

Source of [lovelace-research.com](https://lovelace-research.com), deployed on Vercel from the `emex` branch
(`nextjs` keeps the earlier site as a backup).

- `home/` — the main page (`/`). `python3 home/build.py` builds `home/index.html` into `web/public/home/` (pictures as
  AVIF from `/tools/avif`'s encoder, Pretendard cut down to the page's letters).
- `emex/` — `/space`: an embedding explorer of our projects (`/space/<slug>` per project). Its source (`template.html`, `mine/`, `scripts/`)
  builds into `web/public/emex/`. See [emex/README.md](emex/README.md).
- `web/` — the Next.js app Vercel runs. It only serves static files from `web/public/` (emex, the tools under
  `/tools/<name>`, fonts, icons) through the rewrites and cache headers in `web/next.config.ts`.

Preview locally with `python3 emex/scripts/serve.py`.
