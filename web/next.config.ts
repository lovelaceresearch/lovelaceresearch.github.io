import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  eslint: { ignoreDuringBuilds: true },
  images: { unoptimized: true },
  output: 'standalone',
  // emex is a self-contained static page in public/emex/ (source in ../emex/)
  rewrites: async () => [{ source: '/emex', destination: '/emex/index.html' }]
};

export default nextConfig;

