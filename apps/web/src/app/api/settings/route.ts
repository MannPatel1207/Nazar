import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { settingsPatch } from '@/lib/server/schemas.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx) => {
  const { state } = await getDeps();
  return json({ settings: await state.getOrgSettings(ctx.orgId) });
});

// AI toggle and monthly cap (ADR 0004: opt-in, audited by the store).
export const PATCH = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const patch = await readJson(req, settingsPatch);
  const { state } = await getDeps();
  return json({ settings: await state.updateOrgSettings(ctx.orgId, patch, ctx.userId) });
});
