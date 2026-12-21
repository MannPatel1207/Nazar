import Link from 'next/link';
import { ICON, Icon } from '@/components/icons.tsx';
import { IssueCell, Stat } from '@/components/bits.tsx';
import { CitedText } from '@/components/CitedText.tsx';
import { pageContext, sp1, type SearchParams } from '@/lib/server/page.ts';
import { getOverview, parseRange, RANGES, type RangeKey } from '@/lib/server/data.ts';
import { fmtNum, pct, timeAgo } from '@/lib/format.ts';

export const metadata = { title: 'Overview' };

function greeting(name: string) {
  const h = Number(new Date().toLocaleString('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }));
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  return `${part}, ${name.split(' ')[0]}.`;
}

function axisLabels(from: number, to: number, range: RangeKey): string[] {
  const out: string[] = [];
  for (let i = 0; i < 5; i++) {
    const t = new Date(from + ((to - from) * i) / 4);
    out.push(i === 4 ? 'Now' : range === '24h'
      ? t.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })
      : t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }));
  }
  return out;
}

export default async function OverviewPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await pageContext();
  const range = parseRange(sp1((await searchParams).range));
  const o = await getOverview(ctx, range);
  const max = Math.max(1, ...o.buckets.map((b) => b.crashes + b.errors));
  const change = o.errorsPrev ? (o.errors - o.errorsPrev) / o.errorsPrev : null;
  const needs = o.openFatal;
  const rangeLabel = range === '24h' ? 'last 24 hours' : `last ${range.replace('d', ' days')}`;

  return (
    <main className="main" style={{ gap: 22 }}>
      <div className="row between center">
        <div className="col">
          <h1 className="h1">{greeting(ctx.userName)} {needs ? `${needs} fatal ${needs === 1 ? 'issue needs' : 'issues need'} you.` : 'Nothing fatal is open.'}</h1>
          <span className="sub">{ctx.orgName} · all projects · {rangeLabel}</span>
        </div>
        <div className="row tight center">
          <form action="/issues" className="search" style={{ width: 300, maxWidth: '100%' }} role="search">
            <Icon d={ICON.search} size={16} stroke="#9db3a8" width={2} />
            <label className="sr-only" htmlFor="q">Search issues</label>
            <input id="q" name="q" type="search" placeholder="Search issues…" maxLength={200} />
          </form>
          <div role="group" aria-label="Time range" className="seg">
            {(Object.keys(RANGES) as RangeKey[]).map((r) => (
              <Link key={r} href={r === '24h' ? '/' : `/?range=${r}`} className={r === range ? 'on' : ''} aria-current={r === range ? 'true' : undefined}>{r === '24h' ? '24 h' : r.replace('d', ' d')}</Link>
            ))}
          </div>
        </div>
      </div>

      {!o.hasProjects ? (
        <section className="card ai">
          <h2 className="h2">Send your first event</h2>
          <span className="text2">Create a project, add the SDK (or send a test event) and this page fills in.</span>
          <Link href="/onboarding" className="btn primary" style={{ alignSelf: 'flex-start' }}>Add a project</Link>
        </section>
      ) : null}

      <div className="grid-stats">
        <Stat label="Errors" value={fmtNum(o.errors)} tone={change === null ? 'neutral' : change <= 0 ? 'good' : 'bad'}
          delta={change === null ? 'no data for the previous period' : `${change <= 0 ? '▼' : '▲'} ${Math.abs(Math.round(change * 100))}% vs previous ${range === '24h' ? 'day' : 'period'}`} />
        <Stat label="Users affected" value={fmtNum(o.usersAffected)} tone="neutral" delta="users who sent at least one error" />
        <Stat label="Crash-free (users with events)" value={o.usersAffected ? pct(1 - o.usersCrashed / o.usersAffected) : '—'}
          tone={o.usersCrashed ? 'bad' : 'good'} delta={`${fmtNum(o.usersCrashed)} users crashed · sessions arrive with the SDK`} />
        <Stat red label="Fatal issues open" value={fmtNum(o.openFatal)} delta={`${fmtNum(o.newIssues)} new issues in the ${rangeLabel}`} />
      </div>

      <div className="row">
        <section className="card f2" style={{ gap: 14 }}>
          <div className="row between base tight">
            <h2 className="h2">Errors per {o.bucketMinutes === 60 ? 'hour' : o.bucketMinutes === 360 ? '6 hours' : 'day'}</h2>
            <div className="legend"><span><i className="sw" style={{ background: 'var(--accent)' }} />Handled</span><span><i className="sw" style={{ background: 'var(--red)' }} />Crashes</span></div>
          </div>
          <div className="bars" role="img" aria-label={`${fmtNum(o.errors)} errors in the ${rangeLabel}`}>
            {o.buckets.map((b) => (
              <div className="bar" key={b.t} title={`${new Date(b.t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}: ${b.errors} handled, ${b.crashes} crashes`}>
                {b.crashes ? <div className="c" style={{ height: `${(b.crashes / max) * 100}%` }} /> : null}
                {b.errors ? <div className="e" style={{ height: `${(b.errors / max) * 100}%` }} /> : null}
              </div>
            ))}
            {o.marker ? (
              <>
                <div className="marker" style={{ left: `${o.marker.pos * 100}%` }} />
                <span className="marker-label" style={{ left: `calc(${o.marker.pos * 100}% + 6px)`, ...(o.marker.pos > 0.6 ? { left: 'auto', right: `calc(${(1 - o.marker.pos) * 100}% + 6px)` } : {}) }}>{o.marker.label}</span>
              </>
            ) : null}
          </div>
          <div className="axis">{axisLabels(o.from, o.to, range).map((l, i) => <span key={i}>{l}</span>)}</div>
        </section>

        <section className="card f1">
          <div className="row between center">
            <h2 className="h2">Release Guardian</h2>
            <span className="pill grey">Phase 6</span>
          </div>
          <p className="text2" style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>
            Guardian will watch each new store build and OTA bundle as it rolls out, compare its crash-free rate with the previous one,
            and pause the rollout when it is clearly worse.
          </p>
          <span className="muted" style={{ fontSize: 13 }}>Coming in Phase 6. Until then, the Releases page shows crash and issue counts per release and bundle.</span>
          <div className="row tight" style={{ marginTop: 'auto' }}>
            <Link href="/releases" className="btn primary grow">Open releases</Link>
          </div>
        </section>
      </div>

      <div className="row">
        <section className="card f2" style={{ padding: '18px 6px 6px', gap: 8 }}>
          <div className="row between base" style={{ padding: '0 12px' }}>
            <h2 className="h2">Top unresolved issues</h2>
            <Link href="/issues" style={{ fontSize: 13 }}>All issues →</Link>
          </div>
          {o.top.length === 0 ? <div className="empty">No unresolved issues had events in the {rangeLabel}.</div> : (
            <div style={{ overflowX: 'auto' }}>
              <table className="t" style={{ minWidth: 560 }}>
                <thead><tr><th scope="col" style={{ width: '58%' }}>Issue</th><th scope="col" className="right">Events</th><th scope="col" className="right">Users</th><th scope="col" className="right">Last seen</th></tr></thead>
                <tbody>
                  {o.top.map((r) => (
                    <tr key={r.issue.id}>
                      <td><IssueCell row={r} /></td>
                      <td className="right">{fmtNum(r.events)}</td>
                      <td className="right">{fmtNum(r.users)}</td>
                      <td className="right muted" style={{ fontSize: 13 }}>{timeAgo(r.lastSeen)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card ai f1">
          <div className="row center tight">
            <Icon d={ICON.ask} stroke="#19d38a" />
            <h2 className="h2">Nazar noticed</h2>
          </div>
          {!o.aiEnabled ? (
            <>
              <p className="text2" style={{ margin: 0, fontSize: 14, lineHeight: 1.55 }}>AI is off for this organization. When an admin turns it on, Nazar explains new and regressed issues here, with every claim cited.</p>
              {ctx.isAdmin ? <Link href="/settings?section=ai" className="btn" style={{ alignSelf: 'flex-start' }}>Review AI settings</Link> : null}
            </>
          ) : o.noticed?.aiSummary ? (
            <>
              <span className="small muted">{o.noticed.shortId} · {o.noticed.title}</span>
              <p className="text2" style={{ margin: 0, fontSize: 14, lineHeight: 1.55 }}>
                <CitedText text={o.noticed.aiSummary.text} citations={o.noticed.aiSummary.citations} traceId={o.noticed.aiSummary.traceId} />
              </p>
              <Link href={`/issues/${o.noticed.id}`} style={{ fontSize: 13 }}>Open the issue →</Link>
            </>
          ) : (
            <p className="text2" style={{ margin: 0, fontSize: 14, lineHeight: 1.55 }}>Nothing new to explain. Root causes appear here once AI triage has looked at a new or regressed issue.</p>
          )}
          <div className="col g8" style={{ marginTop: 'auto' }}>
            <Link href={`/ask?q=${encodeURIComponent('Which issues got worse in the last 24 hours, and why?')}`} className="btn sm" style={{ justifyContent: 'flex-start' }}>Which issues got worse in the last 24 hours, and why?</Link>
            <Link href={`/ask?q=${encodeURIComponent('Which release has the most crashes this week?')}`} className="btn sm" style={{ justifyContent: 'flex-start' }}>Which release has the most crashes this week?</Link>
          </div>
        </section>
      </div>

      <section className="card tight" style={{ gap: 12 }}>
        <div className="row between base"><h2 className="h2">Uptime, last 30 days</h2><Link href="/uptime" className="small">Manage monitors →</Link></div>
        {o.monitors.length === 0 ? <span className="muted" style={{ fontSize: 14 }}>No monitors yet. <Link href="/uptime">Add one</Link> for your API or website.</span> : o.monitors.map((m) => (
          <div className="uptime-row" key={m.id}>
            <span style={{ flex: '0 0 180px', fontSize: 14 }} className="wrap-any">{m.name}</span>
            <div className="uptime-days" aria-label={`${m.name}: daily uptime`}>
              {m.days.map((d) => <span key={d.day} title={`${d.day}: ${d.ratio === null ? 'no checks' : pct(d.ratio)}`} className={d.ratio === null ? '' : d.ratio >= 0.999 ? 'up' : d.ratio >= 0.98 ? 'mid' : 'down'} />)}
            </div>
            <span style={{ flex: '0 0 70px', textAlign: 'right', fontSize: 14, fontWeight: 600 }}>{m.pct === null ? '—' : pct(m.pct)}</span>
          </div>
        ))}
      </section>
    </main>
  );
}
