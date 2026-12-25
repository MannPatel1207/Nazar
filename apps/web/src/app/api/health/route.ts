import { ingestHere, isLocalMode, useR2, useTinybird } from '@/lib/server/env.ts';

export const dynamic = 'force-dynamic';

// No secrets, no database call: which backends this deployment is configured for.
export function GET() {
  const local = isLocalMode();
  return Response.json({
    ok: true,
    mode: local ? 'local' : 'production',
    events: local ? 'memory' : useTinybird() ? 'tinybird' : 'postgres',
    files: local ? 'files' : useR2() ? 'r2' : 'postgres',
    ingest: ingestHere() ? 'here' : 'worker',
    env: process.env.VERCEL_ENV ?? (local ? 'local' : 'production')
  }, { headers: { 'cache-control': 'no-store' } });
}
