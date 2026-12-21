import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { askBody } from '@/lib/server/schemas.ts';
import { runAsk } from '@/lib/server/ai.ts';

export const POST = orgRoute({ role: 'member' }, async (ctx, req) => {
  const body = await readJson(req, askBody, 256 * 1024);
  const r = await runAsk(ctx, body.question, body.history);
  return json(r.body, r.status, r.headers);
});
