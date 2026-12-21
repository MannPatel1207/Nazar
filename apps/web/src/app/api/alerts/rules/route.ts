import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { alertRule } from '@/lib/server/schemas.ts';
import { HttpError } from '@/lib/server/context.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx) => {
  const { state } = await getDeps();
  return json({ rules: await state.listAlertRules(ctx.orgId) });
});

export const POST = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const body = await readJson(req, alertRule);
  const { state } = await getDeps();
  const [channels, projects] = await Promise.all([state.listAlertChannels(ctx.orgId), state.listProjects(ctx.orgId)]);
  const chIds = new Set(channels.map((c) => c.id));
  const pIds = new Set(projects.map((p) => p.id));
  if (!body.channelIds.every((id) => chIds.has(id))) throw new HttpError(400, 'unknown_channel');
  if (!body.projectIds.every((id) => pIds.has(id))) throw new HttpError(400, 'unknown_project');
  return json({ rule: await state.createAlertRule(ctx.orgId, body, ctx.userId) }, 201);
});
