'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client/api.ts';

export function IssueActions({ id, status, lastRelease, assigneeId, members }: {
  id: string; status: string; lastRelease: string; assigneeId: string | null; members: { userId: string; name: string }[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function patch(body: Record<string, unknown>) {
    setBusy(true); setErr('');
    try { await api(`/api/issues/${id}`, { method: 'PATCH', body }); router.refresh(); }
    catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  const open = status === 'unresolved';
  return (
    <div className="col g8" style={{ alignItems: 'flex-end' }}>
      <div className="row tight">
        {open ? (
          <>
            <button className="btn primary" disabled={busy} onClick={() => patch({ action: 'resolve' })}>Resolve</button>
            <button className="btn" disabled={busy || !lastRelease} title={lastRelease ? `Reopens only for events from a release after ${lastRelease}` : 'No release seen yet'}
              onClick={() => patch({ action: 'resolve_next' })}>Resolve in next release</button>
            <button className="btn" disabled={busy} onClick={() => patch({ action: 'ignore' })}>Ignore</button>
          </>
        ) : (
          <button className={`btn ${status === 'resolved' ? 'ok' : ''}`} disabled={busy} onClick={() => patch({ action: 'unresolve' })}>
            {status === 'resolved' ? 'Resolved · reopen' : 'Ignored · reopen'}
          </button>
        )}
        <label className="filter"><span className="muted">Assign</span>
          <select disabled={busy} value={assigneeId ?? ''} onChange={(e) => patch({ assigneeId: e.target.value || null })}>
            <option value="">Unassigned</option>
            {members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
          </select>
        </label>
      </div>
      {err ? <div className="notice err" role="alert">{err}</div> : null}
    </div>
  );
}
