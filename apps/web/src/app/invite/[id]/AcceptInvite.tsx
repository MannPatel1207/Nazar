'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { authClient } from '@/lib/client/auth-client.ts';

export function AcceptInvite({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function act(accept: boolean) {
    setBusy(true); setErr('');
    const r = accept ? await authClient.organization.acceptInvitation({ invitationId: id }) : await authClient.organization.rejectInvitation({ invitationId: id });
    setBusy(false);
    if (r.error) { setErr(r.error.message ?? 'This invitation is not valid for your account.'); return; }
    if (accept) {
      const orgId = (r.data as { invitation?: { organizationId?: string } } | null)?.invitation?.organizationId;
      if (orgId) await authClient.organization.setActive({ organizationId: orgId });
    }
    router.push('/');
    router.refresh();
  }
  return (
    <div className="col g12">
      <span className="sub">Accept to see this organization’s projects and issues.</span>
      <div className="row tight">
        <button className="btn primary" disabled={busy} onClick={() => act(true)}>Accept invitation</button>
        <button className="btn" disabled={busy} onClick={() => act(false)}>Decline</button>
      </div>
      {err ? <div className="notice err" role="alert">{err}</div> : null}
    </div>
  );
}
