import path from 'node:path';
import type { NextConfig } from 'next';

// apps/web imports repo code by relative path (packages/*, services/*), so Turbopack and output
// file tracing must see the whole repository, not just this folder.
const repoRoot = path.resolve(process.cwd(), '../..');
const prod = process.env.NODE_ENV === 'production';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  ...(prod ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }] : [])
];

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  turbopack: {
    root: repoRoot,
    // Repo packages (packages/ai, packages/symbolicate, packages/stores) declare these deps in their
    // own package.json, but only apps/web is installed on Vercel: resolve them from here.
    resolveAlias: {
      '@anthropic-ai/sdk': './apps/web/node_modules/@anthropic-ai/sdk',
      'source-map-js': './apps/web/node_modules/source-map-js'
    }
  },
  outputFileTracingRoot: repoRoot,
  // PGlite loads WASM and data files from its package folder; Neon's driver is fine either way.
  serverExternalPackages: ['@electric-sql/pglite', '@neondatabase/serverless'],
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // API responses are JSON only: lock them down completely.
      { source: '/api/:path*', headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'none'" }] }
    ];
  }
};

export default config;
