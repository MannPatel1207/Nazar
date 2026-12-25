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
  // Repo packages (packages/stores, packages/ai, packages/symbolicate) resolve their own npm deps from
  // their own node_modules; vercel.json's installCommand installs them next to apps/web.
  turbopack: { root: repoRoot },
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
