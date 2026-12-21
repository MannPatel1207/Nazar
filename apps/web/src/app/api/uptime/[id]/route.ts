import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { HttpError } from '@/lib/server/context.ts';
import { uptimeMonitorPatch, uuid } from '@/lib/server/schemas.ts';

export const PATCH = orgRoute<{ id: string }>({ role: 'admin' }, async (ctx, req, { id }) => {
  if (!uuid.safeParse(id).success) throw new HttpError(404, 'not_found');
  const patch = await readJson(req, uptimeMonitorPatch);
  const { state } = await getDeps();
  const monitor = await state.updateUptimeMonitor(ctx.orgId, id, patch, ctx.userId);
  if (!monitor) throw new HttpError(404, 'not_found');
  return json({ monitor });
});

export const DELETE = orgRoute<{ id: string }>({ role: 'admin' }, async (ctx, _req, { id }) => {
  if (!uuid.safeParse(id).success) throw new HttpError(404, 'not_found');
  const { state } = await getDeps();
  if (!(await state.deleteUptimeMonitor(ctx.orgId, id, ctx.userId))) throw new HttpError(404, 'not_found');
  return json({ ok: true });
});
