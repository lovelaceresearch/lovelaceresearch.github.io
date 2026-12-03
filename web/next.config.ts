import type { NextConfig } from 'next';
import slugs from './emex-slugs.json';

// The site's main page is emex, a self-contained static page in public/emex/ (source in ../emex/).
// "/", "/about" and one address per project ("/<slug>") all serve it; the page reads the address to decide what to show.
const EMEX = '/emex/index.html';

// Small tools, each a static page in public/tools/<name>/
const TOOLS = ['avif', 'gradient', 'frame', 'opening', 'render'];
// the AVIF encoder (the converter, and the gradient’s AVIF export) may use several cores only on a cross-origin isolated page
const ISOLATE = [
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' }
];

const IMMUTABLE = [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  eslint: { ignoreDuringBuilds: true },
  images: { unoptimized: true },
  output: 'standalone',
  rewrites: async () => ({
    // beforeFiles: ahead of app/page.tsx, so "/" is emex
    beforeFiles: [
      ...['/', '/about', ...slugs.map((slug) => `/${slug}`)].map((source) => ({ source, destination: EMEX })),
      ...TOOLS.map((tool) => ({ source: `/tools/${tool}`, destination: `/tools/${tool}/index.html` }))
    ],
    afterFiles: [],
    fallback: []
  }),
  redirects: async () => [{ source: '/emex', destination: '/', permanent: false }],
  headers: async () => [
    ...['/tools/avif', '/tools/avif/:path*', '/tools/gradient'].map((source) => ({ source, headers: ISOLATE })),
    // emex's pictures, films, fonts and data files are always asked for with ?v=<content hash> (emex/scripts/build_mine.py), so a
    // browser and Vercel's CDN may keep them for good: a returning visitor downloads nothing and revalidates nothing.
    // (The page itself keeps Next's default and is checked on every visit, so a new build shows at once.)
    ...['/emex/img/:path*', '/emex/thumb/:path*', '/emex/video/:path*', '/emex/:file(.*\\.bin)', '/fonts/:path*'].map((source) => ({ source, headers: IMMUTABLE }))
  ]
};

export default nextConfig;
