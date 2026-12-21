import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { uptimeMonitor } from '@/lib/server/schemas.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx) => {
  const { state, events } = await getDeps();
  const [monitors, days] = await Promise.all([
    state.listUptimeMonitors(ctx.orgId),
    events.uptimeSummary(ctx.orgId, new Date(Date.now() - 30 * 86_400_000).toISOString()).catch(() => [])
  ]);
  return json({ monitors, days });
});

export const POST = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const body = await readJson(req, uptimeMonitor);
  const { state } = await getDeps();
  return json({ monitor: await state.createUptimeMonitor(ctx.orgId, body, ctx.userId) }, 201);
});
