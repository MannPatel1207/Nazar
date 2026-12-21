import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { mcpConnection } from '@/lib/server/schemas.ts';
import { seal } from '@/lib/server/secrets.ts';
import { connectionViews } from '@/lib/server/views.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx) => json({ connections: await connectionViews(ctx.orgId) }));

export const POST = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const body = await readJson(req, mcpConnection);
  const { state } = await getDeps();
  const c = await state.createMcpConnection(ctx.orgId, {
    userId: ctx.userId, name: body.name, url: body.url, tokenEnc: body.token ? await seal(body.token) : null, allowedTools: [...new Set(body.allowedTools)], enabled: true
  }, ctx.userId);
  const view = (await connectionViews(ctx.orgId)).find((x) => x.id === c.id);
  return json({ connection: view }, 201);
});
