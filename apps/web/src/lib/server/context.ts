// Who is calling, and for which organization. The org always comes from the session's active
// organization (set by Better Auth), never from client input.

import { getAuth } from './auth.ts';
import { getDeps } from './deps.ts';

export type Role = 'owner' | 'admin' | 'member';

export interface OrgContext {
  userId: string;
  userName: string;
  userEmail: string;
  orgId: string;
  orgName: string;
  orgSlug: string;
  role: Role;
  isAdmin: boolean;
}

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.status = status;
    this.code = code;
  }
}

// Better Auth stores multiple roles comma-separated; the strongest one wins.
export function parseRole(raw: string | null | undefined): Role {
  const roles = String(raw ?? '').split(',').map((r) => r.trim());
  if (roles.includes('owner')) return 'owner';
  if (roles.includes('admin')) return 'admin';
  return 'member';
}

export type ContextResult =
  | { kind: 'ok'; ctx: OrgContext }
  | { kind: 'anonymous' }
  | { kind: 'no-org'; userId: string; userName: string; userEmail: string };

export async function resolveContext(headers: Headers): Promise<ContextResult> {
  const auth = await getAuth();
  const session = await auth.api.getSession({ headers });
  if (!session) return { kind: 'anonymous' };
  const user = session.user;
  const orgId = (session.session as { activeOrganizationId?: string | null }).activeOrganizationId;
  const base = { userId: user.id, userName: user.name || user.email.split('@')[0], userEmail: user.email };
  if (!orgId) return { kind: 'no-org', ...base };

  const ac = await auth.$context;
  const member = await ac.adapter.findOne<{ role: string }>({
    model: 'member',
    where: [{ field: 'organizationId', value: orgId }, { field: 'userId', value: user.id }]
  });
  if (!member) return { kind: 'no-org', ...base }; // removed from the org since the session started
  const org = await ac.adapter.findOne<{ name: string; slug: string }>({ model: 'organization', where: [{ field: 'id', value: orgId }] });
  const role = parseRole(member.role);
  const ctx: OrgContext = { ...base, orgId, orgName: org?.name ?? 'Organization', orgSlug: org?.slug ?? '', role, isAdmin: role !== 'member' };

  // org_settings row on first visit (ADR 0004 defaults: AI off).
  if (!settingsSeen.has(orgId)) {
    await (await getDeps()).state.getOrgSettings(orgId);
    settingsSeen.add(orgId);
  }
  return { kind: 'ok', ctx };
}
const settingsSeen = new Set<string>();

export async function requireApiContext(req: Request): Promise<OrgContext> {
  const r = await resolveContext(req.headers);
  if (r.kind === 'anonymous') throw new HttpError(401, 'unauthenticated');
  if (r.kind === 'no-org') throw new HttpError(403, 'no_active_organization');
  return r.ctx;
}
