import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getAuth } from '@/lib/server/auth.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { invite } from '@/lib/server/schemas.ts';
import { appUrl } from '@/lib/server/env.ts';

export const POST = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const body = await readJson(req, invite);
  const auth = await getAuth();
  const inv = await auth.api.createInvitation({ body: { email: body.email, role: body.role, organizationId: ctx.orgId }, headers: req.headers });
  await (await getDeps()).state.audit(ctx.orgId, ctx.userId, 'member.invite', body.email, { role: body.role });
  return json({ invitation: { id: inv.id, email: inv.email, role: inv.role, url: `${appUrl()}/invite/${inv.id}` } }, 201);
});
