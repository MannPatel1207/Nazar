import Link from 'next/link';
import { ICON, Icon } from '@/components/icons.tsx';
import { IssueTable } from './IssueTable.tsx';
import { pageContext, sp1, type SearchParams } from '@/lib/server/page.ts';
import { ISSUE_TABS, listIssueRows, tabCounts, type IssueTab } from '@/lib/server/data.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { listMembers } from '@/lib/server/members.ts';
import type { Level } from '../../../../../../packages/stores/src/index.ts';

export const metadata = { title: 'Issues' };

const LEVELS: { v: string; label: string }[] = [{ v: '', label: 'Any' }, { v: 'warning', label: 'Warning +' }, { v: 'error', label: 'Error +' }, { v: 'fatal', label: 'Fatal' }];

export default async function IssuesPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await pageContext();
  const sp = await searchParams;
  const tabRaw = sp1(sp.tab) ?? 'unresolved';
  const tab: IssueTab = (ISSUE_TABS.some((t) => t.key === tabRaw) ? tabRaw : 'unresolved') as IssueTab;
  const f = {
    project: (sp1(sp.project) ?? '').slice(0, 64),
    level: (['fatal', 'error', 'warning', 'info'].includes(sp1(sp.level) ?? '') ? sp1(sp.level) : '') as Level | '',
    release: (sp1(sp.release) ?? '').slice(0, 64),
    q: (sp1(sp.q) ?? '').slice(0, 200),
    assignee: (sp1(sp.assignee) ?? '').slice(0, 64),
    before: (sp1(sp.before) ?? '').slice(0, 40)
  };
  const { state } = await getDeps();
  const [projects, members, counts, list] = await Promise.all([
    state.listProjects(ctx.orgId),
    listMembers(ctx.orgId),
    tabCounts(ctx, { projectId: f.project, minLevel: f.level || undefined, release: f.release, q: f.q }),
    listIssueRows(ctx, { tab, projectId: f.project, minLevel: f.level || undefined, release: f.release, q: f.q, before: f.before, assignee: f.assignee, spark: true, limit: 25 })
  ]);
  const qs = (patch: Record<string, string>) => {
    const p = new URLSearchParams();
    const all = { tab, project: f.project, level: f.level, release: f.release, q: f.q, assignee: f.assignee, ...patch };
    for (const [k, v] of Object.entries(all)) if (v && !(k === 'tab' && v === 'unresolved')) p.set(k, v);
    const s = p.toString();
    return s ? `/issues?${s}` : '/issues';
  };

  return (
    <main className="main" style={{ gap: 18 }}>
      <div className="row between end">
        <div className="col">
          <h1 className="h1">Issues</h1>
          <span className="sub">{counts.unresolved} unresolved across {projects.length} {projects.length === 1 ? 'project' : 'projects'} · sorted by last seen</span>
        </div>
        <Link href={`/ask?q=${encodeURIComponent('Summarise the unresolved issues that matter most right now.')}`} className="btn primary">
          <Icon d={ICON.ask} size={16} width={2} />Ask about these issues
        </Link>
      </div>

      <div role="tablist" aria-label="Issue status" className="tabs">
        {ISSUE_TABS.map((t) => (
          <Link key={t.key} role="tab" aria-selected={t.key === tab} href={qs({ tab: t.key, before: '' })} className={`tab${t.key === tab ? ' on' : ''}`}>
            {t.label} <span className="n">{counts[t.key]}</span>
          </Link>
        ))}
      </div>

      <form className="row tight center" action="/issues" role="search">
        {tab !== 'unresolved' ? <input type="hidden" name="tab" value={tab} /> : null}
        <label className="search" style={{ flex: '1 1 280px' }}>
          <Icon d={ICON.search} size={16} stroke="#9db3a8" width={2} />
          <span className="sr-only">Search title, culprit or short id</span>
          <input type="search" name="q" defaultValue={f.q} placeholder="Search title, culprit or short id" maxLength={200} />
        </label>
        <label className="filter"><span className="muted">Project</span>
          <select name="project" defaultValue={f.project}>
            <option value="">All {projects.length}</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="filter"><span className="muted">Level</span>
          <select name="level" defaultValue={f.level}>{LEVELS.map((l) => <option key={l.v} value={l.v}>{l.label}</option>)}</select>
        </label>
        <label className="filter"><span className="muted">Release</span>
          <input name="release" defaultValue={f.release} placeholder="any" maxLength={64} />
        </label>
        <label className="filter"><span className="muted">Assignee</span>
          <select name="assignee" defaultValue={f.assignee}>
            <option value="">Anyone</option><option value="me">Me</option><option value="none">Unassigned</option>
            {members.filter((m) => m.userId !== ctx.userId).map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
          </select>
        </label>
        <button className="btn">Apply</button>
      </form>

      <IssueTable rows={list.rows} members={members.map((m) => ({ userId: m.userId, name: m.name }))} tab={tab} />

      <div className="row between center small muted" style={{ fontSize: 13 }}>
        <span>Showing {list.rows.length} {list.rows.length === 1 ? 'issue' : 'issues'}{f.before ? ' (older page)' : ''}</span>
        <div className="row tight">
          {f.before ? <Link className="btn sm" href={qs({ before: '' })}>First page</Link> : null}
          {list.nextBefore ? <Link className="btn sm" href={qs({ before: list.nextBefore })}>Next</Link> : null}
        </div>
      </div>
    </main>
  );
}
