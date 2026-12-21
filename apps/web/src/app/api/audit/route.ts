import { json, orgRoute } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';

export const GET = orgRoute({ role: 'admin' }, async (ctx) => {
  const { state } = await getDeps();
  return json({ entries: await state.listAudit(ctx.orgId, 200) });
});
