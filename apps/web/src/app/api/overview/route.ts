import { json, orgRoute } from '@/lib/server/api.ts';
import { getOverview, parseRange } from '@/lib/server/data.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx, req) => {
  return json(await getOverview(ctx, parseRange(new URL(req.url).searchParams.get('range'))));
});
