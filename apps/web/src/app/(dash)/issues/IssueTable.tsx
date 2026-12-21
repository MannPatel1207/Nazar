'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Avatar, IssueCell, Sparkline } from '@/components/bits.tsx';
import { api } from '@/lib/client/api.ts';
import { fmtNum, timeAgo } from '@/lib/format.ts';
import type { IssueRow, IssueTab } from '@/lib/server/data.ts';

export function IssueTable({ rows, members, tab }: { rows: IssueRow[]; members: { userId: string; name: string }[]; tab: IssueTab }) {
  const router = useRouter();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const all = rows.length > 0 && sel.size === rows.length;
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  async function bulk(body: { action?: string; assigneeId?: string | null }) {
    setBusy(true); setMsg('');
    try {
      const r = await api<{ updated: number }>('/api/issues/bulk', { method: 'POST', body: { ids: [...sel], ...body } });
      setMsg(`${r.updated} updated`);
      setSel(new Set());
      router.refresh();
    } catch (e) { setMsg((e as Error).message); }
    setBusy(false);
  }

  return (
    <>
      {sel.size > 0 ? (
        <div className="bulkbar">
          <span style={{ fontSize: 14, fontWeight: 600 }}>{sel.size} selected</span>
          {tab !== 'resolved' ? <button className="btn sm primary" disabled={busy} onClick={() => bulk({ action: 'resolve' })}>Resolve</button> : null}
          {tab !== 'resolved' ? <button className="btn sm" disabled={busy} onClick={() => bulk({ action: 'resolve_next' })}>Resolve in next release</button> : null}
          <label className="filter" style={{ minHeight: 36 }}><span className="muted">Assign</span>
            <select disabled={busy} value="" onChange={(e) => bulk({ assigneeId: e.target.value === 'none' ? null : e.target.value })} style={{ minHeight: 34 }}>
              <option value="" disabled>choose…</option><option value="none">Unassign</option>
              {members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
            </select>
          </label>
          {tab !== 'ignored' ? <button className="btn sm" disabled={busy} onClick={() => bulk({ action: 'ignore' })}>Ignore</button> : null}
          {tab === 'resolved' || tab === 'ignored' ? <button className="btn sm" disabled={busy} onClick={() => bulk({ action: 'unresolve' })}>Reopen</button> : null}
          <button className="btn sm" disabled={busy} onClick={() => setSel(new Set())}>Clear</button>
          {msg ? <span className="muted small" role="status">{msg}</span> : null}
        </div>
      ) : msg ? <div className="notice" role="status">{msg}</div> : null}

      <div className="card table">
        {rows.length === 0 ? <div className="empty">No issues match. Issues appear here as soon as the first event arrives.</div> : (
          <table className="t" style={{ minWidth: 940 }}>
            <thead><tr>
              <th scope="col" style={{ width: '4%' }}><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSel(all ? new Set() : new Set(rows.map((r) => r.issue.id)))} /></th>
              <th scope="col" style={{ width: '44%' }}>Issue</th>
              <th scope="col" style={{ width: '12%' }}>Last 24 h</th>
              <th scope="col" className="right" style={{ width: '9%' }}>Events</th>
              <th scope="col" className="right" style={{ width: '8%' }}>Users</th>
              <th scope="col" style={{ width: '14%' }}>Seen</th>
              <th scope="col" style={{ width: '6%' }}>Owner</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.issue.id} className={sel.has(r.issue.id) ? 'sel' : ''}>
                  <td><input type="checkbox" aria-label={`Select ${r.issue.shortId}`} checked={sel.has(r.issue.id)} onChange={() => toggle(r.issue.id)} /></td>
                  <td><IssueCell row={r} /></td>
                  <td><Sparkline values={r.spark} level={r.issue.level} /></td>
                  <td className="right">{fmtNum(r.events)}</td>
                  <td className="right">{fmtNum(r.users)}</td>
                  <td style={{ fontSize: 13 }} className="text2">{timeAgo(r.lastSeen)}<br /><span className="muted2">first {timeAgo(r.firstSeen)}</span></td>
                  <td><Avatar name={r.assigneeName} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
