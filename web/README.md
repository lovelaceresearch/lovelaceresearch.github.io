# web

The Next.js app that Vercel deploys. There are no React pages: everything is a static file in `public/`, and
`next.config.ts` maps addresses onto them.

- `/`, `/about` and `/<slug>` (one per project, from `emex-slugs.json`) → `public/emex/index.html`, built by
  `../emex/scripts/build_mine.py`
- `/tools/<name>` → `public/tools/<name>/index.html`
- versioned emex media (`?v=<hash>`) and fonts are served with a one-year `immutable` cache

`build_mine.py` uses the copy of terser inside `node_modules/next`, so run `npm install` here before building emex.
