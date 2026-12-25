import { getDeps } from '@/lib/server/deps.ts';
import { ingestHere } from '@/lib/server/env.ts';

// The real ingest handler (services/ingest-worker), served by this app in local mode and in the
// "Vercel + Neon" production mode. When a Cloudflare ingest Worker is configured (INGEST_URL), 404.
async function ingest(req: Request): Promise<Response> {
  if (!ingestHere()) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  const d = await getDeps();
  return d.inline!.ingest(req);
}
export const POST = ingest;
export const OPTIONS = ingest;
