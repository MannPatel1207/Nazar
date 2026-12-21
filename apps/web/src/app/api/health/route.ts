import { isLocalMode } from '@/lib/server/env.ts';

export function GET() {
  return Response.json({ ok: true, mode: isLocalMode() ? 'local' : 'production' }, { headers: { 'cache-control': 'no-store' } });
}
