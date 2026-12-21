import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps, invalidateKey } from '@/lib/server/deps.ts';
import { keyPatch } from '@/lib/server/schemas.ts';
import { HttpError } from '@/lib/server/context.ts';

export const PATCH = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const { publicKey, ...patch } = await readJson(req, keyPatch);
  const { state } = await getDeps();
  const key = await state.updateKey(ctx.orgId, publicKey, patch, ctx.userId);
  if (!key) throw new HttpError(404, 'not_found');
  await invalidateKey(publicKey);
  return json({ key });
});
