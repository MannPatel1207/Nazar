import { getDeps } from '@/lib/server/deps.ts';
import { isLocalMode } from '@/lib/server/env.ts';

// Local mode only: the real ingest handler (services/ingest-worker) with local stores, so the whole
// product runs with `npm run dev`. In production ingest runs on Cloudflare Workers and this is 404.
async function ingest(req: Request): Promise<Response> {
  if (!isLocalMode()) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  const d = await getDeps();
  return d.local!.ingest(req);
}
export const POST = ingest;
export const OPTIONS = ingest;
