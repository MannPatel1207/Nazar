import { pageContext } from '@/lib/server/page.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { UptimeForm } from './UptimeForm.tsx';
import { pct, timeAgo } from '@/lib/format.ts';

export const metadata = { title: 'Uptime' };

export default async function UptimePage() {
  const ctx = await pageContext();
  const { state, events } = await getDeps();
  const [monitors, summary] = await Promise.all([
    state.listUptimeMonitors(ctx.orgId),
    events.uptimeSummary(ctx.orgId, new Date(Date.now() - 30 * 86_400_000).toISOString()).catch(() => [])
  ]);
  const days: string[] = [];
  for (let i = 29; i >= 0; i--) days.push(new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10));
  return (
    <main className="main">
      <div className="col"><h1 className="h1">Uptime</h1><span className="sub">HTTPS checks every minute from the jobs Worker. Two failures in a row mark a monitor down and alert.</span></div>
      <section className="card tight" style={{ gap: 14 }}>
        <h2 className="h2">Monitors, last 30 days</h2>
        {monitors.length === 0 ? <span className="muted" style={{ fontSize: 14 }}>No monitors yet.</span> : monitors.map((m) => {
          const rows = summary.filter((s) => s.monitorId === m.id);
          const by = new Map(rows.map((r) => [r.day.slice(0, 10), r]));
          const ok = rows.reduce((s, r) => s + r.okChecks, 0), n = rows.reduce((s, r) => s + r.checks, 0);
          const avg = n ? Math.round(rows.reduce((s, r) => s + r.avgMs * r.checks, 0) / n) : null;
          return (
            <div key={m.id} className="col g8" style={{ borderTop: '1px solid var(--line-2)', paddingTop: 12 }}>
              <div className="row between center">
                <div className="col"><span style={{ fontWeight: 600 }}>{m.name}</span><span className="small muted wrap-any">{m.url} · expects {m.expectStatus}{m.keyword ? ` and “${m.keyword}”` : ''}</span></div>
                <div className="row tight center">
                  <span className={`pill ${m.lastStatus === 'up' ? 'green' : m.lastStatus === 'down' ? 'red' : 'grey'}`}>{m.lastStatus === 'unknown' ? 'Not checked yet' : m.lastStatus === 'up' ? 'Up' : 'Down'}</span>
                  <span className="small muted">{m.lastChecked ? `checked ${timeAgo(m.lastChecked)}` : ''}{avg !== null ? ` · avg ${avg} ms` : ''}</span>
                </div>
              </div>
              <div className="uptime-row">
                <div className="uptime-days">{days.map((d) => { const r = by.get(d); const ratio = r && r.checks ? r.okChecks / r.checks : null; return <span key={d} title={`${d}: ${ratio === null ? 'no checks' : pct(ratio)}`} className={ratio === null ? '' : ratio >= 0.999 ? 'up' : ratio >= 0.98 ? 'mid' : 'down'} />; })}</div>
                <span style={{ flex: '0 0 70px', textAlign: 'right', fontWeight: 600 }}>{n ? pct(ok / n) : '—'}</span>
              </div>
            </div>
          );
        })}
      </section>
      {ctx.isAdmin ? <UptimeForm /> : <span className="small muted">Only admins can add monitors.</span>}
    </main>
  );
}
