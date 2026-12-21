'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { authClient } from '@/lib/client/auth-client.ts';

export function OrgSwitcher({ orgId, orgs, sub }: { orgId: string; orgs: { id: string; name: string }[]; sub: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function pick(id: string) {
    if (id === '__new') { router.push('/welcome?new=1'); return; }
    setBusy(true);
    await authClient.organization.setActive({ organizationId: id });
    setBusy(false);
    router.push('/');
    router.refresh();
  }
  return (
    <label className="org-switch">
      <span className="sr-only">Organization</span>
      <select value={orgId} disabled={busy} onChange={(e) => pick(e.target.value)}>
        {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        <option value="__new">+ New organization</option>
      </select>
      <span className="muted small">{sub}</span>
    </label>
  );
}
