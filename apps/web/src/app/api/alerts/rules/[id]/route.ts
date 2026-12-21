import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { HttpError } from '@/lib/server/context.ts';
import { alertRulePatch, uuid } from '@/lib/server/schemas.ts';

export const PATCH = orgRoute<{ id: string }>({ role: 'admin' }, async (ctx, req, { id }) => {
  if (!uuid.safeParse(id).success) throw new HttpError(404, 'not_found');
  const patch = await readJson(req, alertRulePatch);
  const { state } = await getDeps();
  if (patch.channelIds || patch.projectIds) {
    const [channels, projects] = await Promise.all([state.listAlertChannels(ctx.orgId), state.listProjects(ctx.orgId)]);
    const chIds = new Set(channels.map((c) => c.id));
    const pIds = new Set(projects.map((p) => p.id));
    if (patch.channelIds && !patch.channelIds.every((c) => chIds.has(c))) throw new HttpError(400, 'unknown_channel');
    if (patch.projectIds && !patch.projectIds.every((p) => pIds.has(p))) throw new HttpError(400, 'unknown_project');
  }
  const rule = await state.updateAlertRule(ctx.orgId, id, patch, ctx.userId);
  if (!rule) throw new HttpError(404, 'not_found');
  return json({ rule });
});

export const DELETE = orgRoute<{ id: string }>({ role: 'admin' }, async (ctx, _req, { id }) => {
  if (!uuid.safeParse(id).success) throw new HttpError(404, 'not_found');
  const { state } = await getDeps();
  if (!(await state.deleteAlertRule(ctx.orgId, id, ctx.userId))) throw new HttpError(404, 'not_found');
  return json({ ok: true });
});
