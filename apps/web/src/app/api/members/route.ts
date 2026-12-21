import { json, orgRoute } from '@/lib/server/api.ts';
import { listInvitations, listMembers } from '@/lib/server/members.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx) => {
  const [members, invitations] = await Promise.all([listMembers(ctx.orgId), ctx.isAdmin ? listInvitations(ctx.orgId) : Promise.resolve([])]);
  return json({ members, invitations });
});
