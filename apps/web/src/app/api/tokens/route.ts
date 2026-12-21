import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { apiToken } from '@/lib/server/schemas.ts';
import { tokenViews } from '@/lib/server/views.ts';
import type { Scope } from '../../../../../../packages/stores/src/index.ts';

export const GET = orgRoute({ role: 'admin' }, async (ctx) => json({ tokens: await tokenViews(ctx.orgId) }));

// The token is returned once, here. Only its sha256 is stored.
export const POST = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const body = await readJson(req, apiToken);
  const { state } = await getDeps();
  const expiresAt = body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86_400_000).toISOString() : null;
  const { token, record } = await state.createApiToken(ctx.orgId, ctx.userId, body.name, [...new Set(body.scopes)] as Scope[], expiresAt);
  return json({ token, record }, 201);
});
