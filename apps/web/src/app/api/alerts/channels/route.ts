import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { alertChannel } from '@/lib/server/schemas.ts';
import { seal } from '@/lib/server/secrets.ts';
import { channelViews } from '@/lib/server/views.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx) => json({ channels: await channelViews(ctx.orgId) }));

export const POST = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const { kind, name, ...config } = await readJson(req, alertChannel);
  const { state } = await getDeps();
  const ch = await state.createAlertChannel(ctx.orgId, { kind, name, configEnc: await seal(JSON.stringify(config)) }, ctx.userId);
  const view = (await channelViews(ctx.orgId)).find((c) => c.id === ch.id);
  return json({ channel: view }, 201);
});
