import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getAuth } from '@/lib/server/auth.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { HttpError } from '@/lib/server/context.ts';
import { memberRole } from '@/lib/server/schemas.ts';
import { listMembers } from '@/lib/server/members.ts';

async function target(orgId: string, memberId: string) {
  const m = (await listMembers(orgId)).find((x) => x.memberId === memberId);
  if (!m) throw new HttpError(404, 'not_found');
  return m;
}

export const PATCH = orgRoute<{ memberId: string }>({ role: 'admin' }, async (ctx, req, { memberId }) => {
  const { role } = await readJson(req, memberRole);
  const m = await target(ctx.orgId, memberId);
  if ((role === 'owner' || m.role === 'owner') && ctx.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only owners can grant or change the owner role.');
  const auth = await getAuth();
  await auth.api.updateMemberRole({ body: { memberId, role, organizationId: ctx.orgId }, headers: req.headers });
  await (await getDeps()).state.audit(ctx.orgId, ctx.userId, 'member.role', m.userId, { role });
  return json({ ok: true });
});

export const DELETE = orgRoute<{ memberId: string }>({ role: 'admin' }, async (ctx, req, { memberId }) => {
  const m = await target(ctx.orgId, memberId);
  if (m.role === 'owner' && ctx.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only owners can remove an owner.');
  const auth = await getAuth();
  await auth.api.removeMember({ body: { memberIdOrEmail: memberId, organizationId: ctx.orgId }, headers: req.headers });
  await (await getDeps()).state.audit(ctx.orgId, ctx.userId, 'member.remove', m.userId, {});
  return json({ ok: true });
});
