import { json, orgRoute } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { HttpError } from '@/lib/server/context.ts';
import { uuid } from '@/lib/server/schemas.ts';

export const DELETE = orgRoute<{ id: string }>({ role: 'admin' }, async (ctx, _req, { id }) => {
  if (!uuid.safeParse(id).success) throw new HttpError(404, 'not_found');
  const { state } = await getDeps();
  if (!(await state.deleteMcpConnection(ctx.orgId, id, ctx.userId))) throw new HttpError(404, 'not_found');
  return json({ ok: true });
});
