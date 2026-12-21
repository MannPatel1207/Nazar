// Org members and invitations, read from Better Auth's tables through its adapter.

import { getAuth } from './auth.ts';
import { parseRole, type Role } from './context.ts';

export interface MemberView { memberId: string; userId: string; name: string; email: string; role: Role; createdAt: string }
export interface InvitationView { id: string; email: string; role: string; status: string; expiresAt: string }

export async function listMembers(orgId: string): Promise<MemberView[]> {
  const ac = await (await getAuth()).$context;
  const members = await ac.adapter.findMany<{ id: string; userId: string; role: string; createdAt: Date }>({
    model: 'member', where: [{ field: 'organizationId', value: orgId }], limit: 500
  });
  if (members.length === 0) return [];
  const users = await ac.adapter.findMany<{ id: string; name: string; email: string }>({
    model: 'user', where: [{ field: 'id', operator: 'in', value: members.map((m) => m.userId) }], limit: 500
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return members.map((m) => {
    const u = byId.get(m.userId);
    return {
      memberId: m.id, userId: m.userId, name: u?.name || u?.email?.split('@')[0] || 'Unknown', email: u?.email ?? '',
      role: parseRole(m.role), createdAt: new Date(m.createdAt).toISOString()
    };
  });
}

export async function listInvitations(orgId: string): Promise<InvitationView[]> {
  const ac = await (await getAuth()).$context;
  const rows = await ac.adapter.findMany<{ id: string; email: string; role: string; status: string; expiresAt: Date }>({
    model: 'invitation', where: [{ field: 'organizationId', value: orgId }, { field: 'status', value: 'pending' }], limit: 200
  });
  return rows.map((r) => ({ id: r.id, email: r.email, role: r.role, status: r.status, expiresAt: new Date(r.expiresAt).toISOString() }));
}

export async function isMember(orgId: string, userId: string): Promise<boolean> {
  const ac = await (await getAuth()).$context;
  const m = await ac.adapter.findOne({ model: 'member', where: [{ field: 'organizationId', value: orgId }, { field: 'userId', value: userId }] });
  return Boolean(m);
}

export async function listUserOrgs(userId: string): Promise<{ id: string; name: string }[]> {
  const ac = await (await getAuth()).$context;
  const ms = await ac.adapter.findMany<{ organizationId: string }>({ model: 'member', where: [{ field: 'userId', value: userId }], limit: 100 });
  if (ms.length === 0) return [];
  const orgs = await ac.adapter.findMany<{ id: string; name: string }>({
    model: 'organization', where: [{ field: 'id', operator: 'in', value: ms.map((m) => m.organizationId) }], limit: 100
  });
  return orgs.map((o) => ({ id: o.id, name: o.name })).sort((a, b) => a.name.localeCompare(b.name));
}
