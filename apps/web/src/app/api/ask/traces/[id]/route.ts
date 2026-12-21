import { json, orgRoute } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { HttpError } from '@/lib/server/context.ts';

export const GET = orgRoute<{ id: string }>({ role: 'member' }, async (ctx, _req, { id }) => {
  const { state } = await getDeps();
  const trace = await state.getTrace(ctx.orgId, id);
  if (!trace) throw new HttpError(404, 'not_found');
  return json({ trace });
});
