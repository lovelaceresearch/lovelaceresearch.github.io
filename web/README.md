# web

The Next.js app that Vercel deploys. Everything but the shop is a static file in `public/`, and
`next.config.ts` maps addresses onto them.

- `/` → `public/home/index.html`, built by `../home/build.py`
- `/space`, `/space/about` and `/space/<slug>` (one per project, from `emex-slugs.json`) → `public/emex/index.html`, built by
  `../emex/scripts/build_mine.py`; the old addresses (`/about`, `/<slug>`, `/emex`) redirect there
- `/tools/<name>` → `public/tools/<name>/index.html`
- versioned emex media (`?v=<hash>`) and fonts are served with a one-year `immutable` cache

`build_mine.py` uses the copy of terser inside `node_modules/next`, so run `npm install` here before building emex.

## Shop

`/shop` (`src/app/shop/`) sells what `src/lib/shop/catalog.ts` lists, paid through Toss Payments (v2 SDK, 결제창형).

1. The page asks `POST /api/shop/orders` for an order. The server prices it from the catalog and signs it
   (`src/lib/shop/order.ts`): there is no order database, the signed token is the record of what was asked for.
2. Toss's payment window opens with that amount and returns the buyer to `/shop/success?token=…&paymentKey=…&orderId=…&amount=…`.
3. The success page checks the token against what came back and only then confirms the payment with the secret key
   (`src/lib/shop/toss.ts`). Nothing is charged before that.

Keys come from the environment only (see `.env.example`); this repository is public, so none is ever committed.
Test keys everywhere except Vercel's Production environment: the server refuses a live secret key outside it.
The delivery address is checked by the server when it prices the order, travels with the payment as Toss's `metadata`
(`src/lib/shop/shipping.ts`) and is compared, after the payment, with a hash the server signed into the order token.
It is never put in an address bar or a log. Paid orders, with their addresses, are read from Toss (the dashboard, or
the payment by its key); nothing here stores them or sends a confirmation mail yet.
