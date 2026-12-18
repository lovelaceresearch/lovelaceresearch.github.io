import type { NextConfig } from 'next';
import slugs from './emex-slugs.json';

// The main page is a static page in public/home/.
const HOME = '/home/index.html';
// emex, the embedding explorer of our projects, is a self-contained static page in public/emex/ (source in ../emex/).
// "/space", "/space/about" and one address per project ("/space/<slug>") all serve it; the page reads the address to decide what to show.
// It used to be the main page: its old addresses ("/about", "/<slug>", "/emex") go to their place under /space.
const EMEX = '/emex/index.html';

// Small tools, each a static page in public/tools/<name>/
const TOOLS = ['avif', 'gradient', 'frame', 'opening', 'render'];
// the AVIF encoder (the converter, and the gradient’s AVIF export) may use several cores only on a cross-origin isolated page
const ISOLATE = [
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' }
];

const IMMUTABLE = [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }];

// The shop (src/app/shop, src/app/api/shop): the only pages that are not static files.
// The address of /shop/success carries a payment key, so other sites learn at most our origin from a link or a script there;
// no other site may frame a page with a buy button on it.
const SHOP = [
  { key: 'Referrer-Policy', value: 'strict-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' }
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  eslint: { ignoreDuringBuilds: true },
  images: { unoptimized: true },
  output: 'standalone',
  rewrites: async () => ({
    // beforeFiles: ahead of app/page.tsx
    beforeFiles: [
      { source: '/', destination: HOME },
      ...['/space', '/space/about', ...slugs.map((slug) => `/space/${slug}`)].map((source) => ({ source, destination: EMEX })),
      ...TOOLS.map((tool) => ({ source: `/tools/${tool}`, destination: `/tools/${tool}/index.html` }))
    ],
    afterFiles: [],
    fallback: []
  }),
  redirects: async () => [
    { source: '/emex', destination: '/space', permanent: false },
    ...['about', ...slugs].map((name) => ({ source: `/${name}`, destination: `/space/${name}`, permanent: false }))
  ],
  headers: async () => [
    ...['/shop', '/shop/:path*', '/api/shop/:path*'].map((source) => ({ source, headers: SHOP })),
    ...['/tools/avif', '/tools/avif/:path*', '/tools/gradient'].map((source) => ({ source, headers: ISOLATE })),
    // emex's pictures, films, fonts and data files are always asked for with ?v=<content hash> (emex/scripts/build_mine.py), so a
    // browser and Vercel's CDN may keep them for good: a returning visitor downloads nothing and revalidates nothing.
    // (The page itself keeps Next's default and is checked on every visit, so a new build shows at once.)
    ...['/emex/img/:path*', '/emex/thumb/:path*', '/emex/video/:path*', '/emex/:file(.*\\.bin)', '/fonts/:path*', '/home/img/:path*', '/home/fonts/:path*'].map((source) => ({ source, headers: IMMUTABLE }))
  ]
};

export default nextConfig;
