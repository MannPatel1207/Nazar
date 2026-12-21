import Link from 'next/link';
import { ICON, Icon, LevelBadge } from '@/components/icons.tsx';
import { CitedText } from '@/components/CitedText.tsx';
import { Bar } from '@/components/bits.tsx';
import { IssueActions } from './IssueActions.tsx';
import { StackTrace } from './StackTrace.tsx';
import { orNotFound, pageContext, sp1, type SearchParams } from '@/lib/server/page.ts';
import { getIssueDetail, getIssueEvents } from '@/lib/server/data.ts';
import { listMembers } from '@/lib/server/members.ts';
import { fmtClock, fmtDateTime, fmtNum, timeAgo } from '@/lib/format.ts';

export const metadata = { title: 'Issue' };

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const BAR_COLORS = ['#ff6b81', '#19d38a', '#6cb6ff', '#f2b84b', '#c9dbd2'];

export default async function IssuePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const ctx = await pageContext();
  const { id } = await params;
  const sp = await searchParams;
  const tab = sp1(sp.tab) === 'events' ? 'events' : 'details';
  const offset = Math.max(0, Math.min(10_000, Number(sp1(sp.offset) ?? '0') || 0));
  const [d, members] = await Promise.all([orNotFound(getIssueDetail(ctx, id)), listMembers(ctx.orgId)]);
  const { row } = d;
  const i = row.issue;
  const page = tab === 'events' ? await getIssueEvents(ctx, id, offset, 20) : null;
  const p = (d.latest?.payload ?? {}) as Record<string, unknown>;
  const device = (p.device ?? {}) as Record<string, unknown>;
  const tags = (p.tags && typeof p.tags === 'object' ? Object.entries(p.tags as Record<string, unknown>) : []).filter(([, v]) => typeof v === 'string').slice(0, 12);
  const release = (p.release ?? {}) as Record<string, unknown>;

  return (
    <main className="main" style={{ gap: 18, paddingTop: 24 }}>
      <Link href="/issues" style={{ fontSize: 13 }}>← Issues</Link>
      <div className="row between" style={{ alignItems: 'flex-start', gap: 16 }}>
        <div className="col g8" style={{ flex: '1 1 520px', minWidth: 0 }}>
          <div className="row tight center">
            <LevelBadge level={i.level} large />
            {row.isNew && i.status === 'unresolved' ? <span className="tag new" style={{ fontSize: 12, padding: '1px 7px' }}>New{i.firstRelease ? ` in ${i.firstRelease}` : ''}</span> : null}
            {row.regressed ? <span className="tag regressed" style={{ fontSize: 12, padding: '1px 7px' }}>Regressed {timeAgo(i.regressedAt)}</span> : null}
            {i.status === 'resolved' ? <span className="tag resolved" style={{ fontSize: 12, padding: '1px 7px' }}>Resolved{i.resolvedInRelease ? ` · reopens on ${i.resolvedInRelease}+` : ''}</span> : null}
            {i.status === 'ignored' ? <span className="tag ignored" style={{ fontSize: 12, padding: '1px 7px' }}>Ignored</span> : null}
            <span className="small muted">{i.shortId} · {row.projectName} · {i.platform}</span>
          </div>
          <h1 className="h1 wrap-any" style={{ fontSize: 30, lineHeight: 1.15 }}>{i.title}</h1>
          {i.culprit ? <span className="mono text2 wrap-any" style={{ fontSize: 14 }}>{i.culprit}</span> : null}
        </div>
        <IssueActions id={i.id} status={i.status} lastRelease={i.lastRelease} assigneeId={i.assigneeId}
          members={members.map((m) => ({ userId: m.userId, name: m.name }))} />
      </div>

      <div className="grid-mini">
        <div className="mini"><div className="label">Events (30 d)</div><div className="val">{fmtNum(row.events)}</div></div>
        <div className="mini"><div className="label">Users (30 d)</div><div className="val">{fmtNum(row.users)}</div></div>
        <div className="mini"><div className="label">First seen</div><div className="val sm">{timeAgo(i.firstSeen)}{i.firstRelease ? ` · v${i.firstRelease}` : ''}</div></div>
        <div className="mini"><div className="label">Last seen</div><div className="val sm">{timeAgo(row.lastSeen)}{i.lastRelease ? ` · v${i.lastRelease}` : ''}</div></div>
        <div className="mini"><div className="label">Owner</div><div className="val sm">{row.assigneeName ?? 'Unassigned'}</div></div>
      </div>

      <div role="tablist" aria-label="Issue sections" className="tabs">
        <Link role="tab" aria-selected={tab === 'details'} href={`/issues/${i.id}`} className={`tab${tab === 'details' ? ' on' : ''}`}>Details</Link>
        <Link role="tab" aria-selected={tab === 'events'} href={`/issues/${i.id}?tab=events`} className={`tab${tab === 'events' ? ' on' : ''}`}>Events <span className="n">{fmtNum(row.events)}</span></Link>
      </div>

      {tab === 'events' && page ? (
        <section className="card table">
          {page.events.length === 0 ? <div className="empty">No events on this page.</div> : (
            <table className="t" style={{ minWidth: 760 }}>
              <thead><tr><th scope="col">Time (IST)</th><th scope="col">Event id</th><th scope="col">Release</th><th scope="col">User</th><th scope="col">Device</th><th scope="col">Screen</th></tr></thead>
              <tbody>
                {page.events.map((e) => {
                  const dv = ((e.payload as Record<string, unknown>).device ?? {}) as Record<string, unknown>;
                  return (
                    <tr key={e.eventId}>
                      <td style={{ fontSize: 13 }}>{fmtDateTime(e.ts)}</td>
                      <td className="mono small">{e.eventId.slice(0, 8)}</td>
                      <td style={{ fontSize: 13 }}>{e.release || '—'}{e.bundle ? ` (${e.bundle})` : ''}</td>
                      <td className="mono small">{e.userId || '—'}</td>
                      <td style={{ fontSize: 13 }}>{[str(dv.model), [str(dv.os), str(dv.osv)].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || '—'}</td>
                      <td style={{ fontSize: 13 }}>{e.screen || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="row between center" style={{ padding: '10px 14px', borderTop: '1px solid var(--line)' }}>
            <span className="small muted">Events {offset + 1}–{offset + page.events.length}</span>
            <div className="row tight">
              {offset > 0 ? <Link className="btn sm" href={`/issues/${i.id}?tab=events&offset=${Math.max(0, offset - 20)}`}>Newer</Link> : null}
              {page.events.length === 20 ? <Link className="btn sm" href={`/issues/${i.id}?tab=events&offset=${offset + 20}`}>Older</Link> : null}
            </div>
          </div>
        </section>
      ) : (
        <div className="row" style={{ alignItems: 'flex-start', gap: 16 }}>
          <div className="col g16 f2">
            {i.aiSummary ? (
              <section className="card ai" style={{ gap: 10, padding: '16px 18px' }}>
                <div className="card-head">
                  <h2 className="h2 sm row center tight"><Icon d={ICON.ask} size={16} stroke="#19d38a" />AI root cause</h2>
                  <Link href={`/ask?trace=${encodeURIComponent(i.aiSummary.traceId)}`} style={{ fontSize: 13 }}>View trace</Link>
                </div>
                <p className="text2" style={{ margin: 0, fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
                  <CitedText text={i.aiSummary.text} citations={i.aiSummary.citations} traceId={i.aiSummary.traceId} />
                </p>
                <span className="small muted">Generated {timeAgo(i.aiSummary.at)}. Check the sources before acting.</span>
              </section>
            ) : null}

            <StackTrace frames={d.frames} raw={d.rawStack} exceptionType={d.exceptionType} exceptionValue={d.exceptionValue}
              symbolicated={d.symbolicated} missing={d.missingDebugFiles} releaseKey={d.releaseKey} />

            <section className="card tight" style={{ gap: 4 }}>
              <h2 className="h2 sm" style={{ marginBottom: 8 }}>What happened before the {i.level === 'fatal' ? 'crash' : 'error'}</h2>
              {d.crumbs.length === 0 ? <span className="muted" style={{ fontSize: 14 }}>The latest event has no breadcrumbs.</span> : d.crumbs.map((c, idx) => (
                <div className="crumb" key={idx}>
                  <span className="t">{fmtClock(c.t)}</span>
                  <span className={`k ${['nav', 'http', 'tap', 'error'].includes(c.k) ? c.k : ''}`}>{c.k || 'log'}</span>
                  <span className="m">{c.m}</span>
                </div>
              ))}
              {d.latest ? (
                <div className="crumb">
                  <span className="t">{fmtClock(d.latest.ts)}</span>
                  <span className="k error">error</span>
                  <span className="m">{d.exceptionType || 'Error'} thrown{i.culprit ? ` in ${i.culprit}` : ''}</span>
                </div>
              ) : null}
            </section>
          </div>

          <aside className="col g16 f1">
            <section className="card tight" style={{ gap: 10, padding: '16px 18px' }}>
              <h2 className="h2 sm">Where it happens</h2>
              {d.breakdowns.every((b) => b.rows.length === 0) ? <span className="muted small">No events in the last 30 days.</span> : null}
              {d.breakdowns.filter((b) => b.rows.length).map((b) => {
                const total = b.rows.reduce((s, r) => s + r.events, 0) || 1;
                return (
                  <div className="col g8" key={b.dim} style={{ marginTop: 4 }}>
                    <span className="small muted">{b.label}</span>
                    {b.rows.slice(0, 4).map((r, idx) => (
                      <div className="col" key={r.value} style={{ gap: 3 }}>
                        <div className="kv"><span className="wrap-any">{r.value}</span><span className="muted">{Math.round((r.events / total) * 100)}%</span></div>
                        <Bar ratio={r.events / total} color={BAR_COLORS[idx % BAR_COLORS.length]} />
                      </div>
                    ))}
                  </div>
                );
              })}
            </section>

            <section className="card tight" style={{ gap: 10, padding: '16px 18px' }}>
              <h2 className="h2 sm">Latest event</h2>
              {!d.latest ? <span className="muted small">No events stored for this issue (they may have passed the retention window).</span> : (
                <>
                  <div className="grid-2">
                    <div><div className="muted small">User</div><span className="mono">{d.latest.userId || 'anonymous'}</span></div>
                    <div><div className="muted small">When</div>{fmtDateTime(d.latest.ts)}</div>
                    <div><div className="muted small">Device</div>{str(device.model) || '—'}</div>
                    <div><div className="muted small">OS</div>{[str(device.os), str(device.osv)].filter(Boolean).join(' ') || '—'}</div>
                    <div><div className="muted small">Network</div>{[str(device.net).toUpperCase(), device.lowData === true ? 'data saver' : ''].filter(Boolean).join(', ') || '—'}</div>
                    <div><div className="muted small">Screen</div>{d.latest.screen || '—'}</div>
                    <div><div className="muted small">Release</div>{str(release.version) || '—'}{str(release.build) ? ` (${str(release.build)})` : ''}</div>
                    <div><div className="muted small">Environment</div>{str(p.environment) || 'production'}</div>
                    {tags.map(([k, v]) => <div key={k}><div className="muted small wrap-any">{k}</div><span className="wrap-any">{String(v)}</span></div>)}
                  </div>
                  <span className="small muted">Event {d.latest.eventId}</span>
                </>
              )}
            </section>

            <section className="card tight" style={{ gap: 8, padding: '16px 18px' }}>
              <h2 className="h2 sm">Linked</h2>
              <div className="kv"><span>Source maps</span><span className={d.symbolicated ? 'green' : 'muted'}>{d.symbolicated ? 'Applied' : d.releaseKey ? `None for ${d.releaseKey}` : '—'}</span></div>
              <div className="kv"><span>Resolved by</span><span className="muted">{i.resolvedBy ? (members.find((m) => m.userId === i.resolvedBy)?.name ?? 'Former member') : '—'}</span></div>
              <div className="kv"><span>Fingerprint</span><span className="mono small muted">{i.fingerprint.slice(0, 12)}</span></div>
            </section>
          </aside>
        </div>
      )}
    </main>
  );
}
