import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { HttpError } from '@/lib/server/context.ts';
import { alertChannelPatch, uuid } from '@/lib/server/schemas.ts';
import { seal } from '@/lib/server/secrets.ts';
import { channelViews } from '@/lib/server/views.ts';

export const PATCH = orgRoute<{ id: string }>({ role: 'admin' }, async (ctx, req, { id }) => {
  if (!uuid.safeParse(id).success) throw new HttpError(404, 'not_found');
  const body = await readJson(req, alertChannelPatch);
  const { state } = await getDeps();
  const existing = (await state.listAlertChannels(ctx.orgId)).find((c) => c.id === id);
  if (!existing) throw new HttpError(404, 'not_found');
  let patch: { name?: string; configEnc?: string } = { name: body.name };
  if ('kind' in body) {
    if (body.kind !== existing.kind) throw new HttpError(400, 'kind_mismatch', 'Create a new channel to change its kind.');
    const { kind: _k, name: _n, ...config } = body;
    patch = { name: body.name, configEnc: await seal(JSON.stringify(config)) };
  }
  await state.updateAlertChannel(ctx.orgId, id, patch, ctx.userId);
  return json({ channel: (await channelViews(ctx.orgId)).find((c) => c.id === id) });
});

// Deleting a channel also removes it from every rule that sent to it.
export const DELETE = orgRoute<{ id: string }>({ role: 'admin' }, async (ctx, _req, { id }) => {
  if (!uuid.safeParse(id).success) throw new HttpError(404, 'not_found');
  const { state } = await getDeps();
  if (!(await state.deleteAlertChannel(ctx.orgId, id, ctx.userId))) throw new HttpError(404, 'not_found');
  return json({ ok: true });
});
