import Link from 'next/link';
import { Bar } from '@/components/bits.tsx';
import { pageContext, sp1, type SearchParams } from '@/lib/server/page.ts';
import { getReleases } from '@/lib/server/data.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { fmtDateTime, fmtNum, pct } from '@/lib/format.ts';

export const metadata = { title: 'Releases' };

export default async function ReleasesPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await pageContext();
  const { state } = await getDeps();
  const projects = await state.listProjects(ctx.orgId);
  const want = sp1((await searchParams).project) ?? '';
  const project = projects.find((p) => p.id === want) ?? null;
  const rows = await getReleases(ctx, project?.id).catch(() => []);
  const best = rows.filter((r) => r.crashFree !== null).map((r) => r.crashFree as number);
  const median = best.length ? [...best].sort((a, b) => a - b)[Math.floor(best.length / 2)] : null;

  return (
    <main className="main">
      <div className="row between end">
        <div className="col">
          <h1 className="h1">Releases</h1>
          <span className="sub">{project ? project.name : 'All projects'} · store versions and OTA bundles · last 30 days</span>
        </div>
        <div role="group" aria-label="Project" className="seg">
          <Link href="/releases" className={!project ? 'on' : ''}>All</Link>
          {projects.map((p) => <Link key={p.id} href={`/releases?project=${encodeURIComponent(p.id)}`} className={project?.id === p.id ? 'on' : ''}>{p.name}</Link>)}
        </div>
      </div>

      <section className="card" style={{ border: '2px dashed var(--line-3)', borderRadius: 16, padding: 20 }}>
        <div className="row between center">
          <div className="col g8">
            <div className="row tight center"><h2 className="h2" style={{ fontSize: 20 }}>Release Guardian</h2><span className="pill grey">Coming in Phase 6</span></div>
            <span className="text2" style={{ fontSize: 14, maxWidth: 760 }}>
              Guardian will compare each new store build or OTA bundle with the previous one while it rolls out, and pause the rollout
              (hot-updater, Expo, Play staged rollout) when crash-free sessions drop past your policy with enough confidence. It needs
              session data from the SDK, which arrives with the Phase 1 SDKs.
            </span>
          </div>
        </div>
      </section>

      <section className="card table">
        <div className="card-pad"><h2 className="h2">All releases</h2></div>
        {rows.length === 0 ? <div className="empty">No events with a release in the last 30 days.</div> : (
          <table className="t" style={{ minWidth: 860 }}>
            <thead><tr>
              <th scope="col" style={{ width: '26%' }}>Release</th><th scope="col">Type</th><th scope="col" style={{ width: '18%' }}>Share of affected users</th>
              <th scope="col" className="right">Crash-free (users with events)</th><th scope="col" className="right">Issues</th><th scope="col" className="right">Events</th><th scope="col">Health</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => {
                const bad = median !== null && r.crashFree !== null && r.crashFree < median - 0.003;
                return (
                  <tr key={r.release + '|' + r.bundle}>
                    <td><span style={{ fontWeight: 600 }}>{r.release || '(no release)'}{r.bundle ? ` · bundle ${r.bundle}` : ''}</span><br /><span className="small muted">first {fmtDateTime(r.firstSeen)}</span></td>
                    <td>{r.type === 'OTA' ? 'OTA' : 'Store build'}</td>
                    <td><div className="row center tight" style={{ flexWrap: 'nowrap' }}><div className="grow"><Bar ratio={r.adoption} color={r.type === 'OTA' ? undefined : 'var(--blue)'} /></div><span className="small">{Math.round(r.adoption * 100)}%</span></div></td>
                    <td className={`right${bad ? ' red' : ''}`}>{r.crashFree === null ? '—' : pct(r.crashFree)}</td>
                    <td className={`right${bad ? ' red' : ''}`}><Link href={`/issues?release=${encodeURIComponent(r.release)}`}>{fmtNum(r.issues)}</Link></td>
                    <td className="right">{fmtNum(r.events)}</td>
                    <td><span className="small" style={{ color: bad ? 'var(--red-2)' : r.usersCrashed ? 'var(--amber)' : 'var(--accent)' }}>{bad ? 'Worse than usual' : r.usersCrashed ? `${fmtNum(r.usersCrashed)} users crashed` : 'No crashes'}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <span className="small muted">Crash-free here counts only users who sent at least one event, so it is lower than a session-based rate. Share is among users who sent events.</span>
    </main>
  );
}
