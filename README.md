# Lovelace Research

Source of [lovelace-research.com](https://lovelace-research.com), deployed on Vercel from the `emex` branch
(`nextjs` keeps the earlier site as a backup).

- `emex/` — the main page: an embedding explorer of our projects. Its source (`template.html`, `mine/`, `scripts/`)
  builds into `web/public/emex/`. See [emex/README.md](emex/README.md).
- `web/` — the Next.js app Vercel runs. It only serves static files from `web/public/` (emex, the tools under
  `/tools/<name>`, fonts, icons) through the rewrites and cache headers in `web/next.config.ts`.

Preview locally with `python3 emex/scripts/serve.py`.
