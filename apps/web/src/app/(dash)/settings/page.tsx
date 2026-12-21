import Link from 'next/link';
import { pageContext, sp1, type SearchParams } from '@/lib/server/page.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { listInvitations, listMembers } from '@/lib/server/members.ts';
import { channelViews } from '@/lib/server/views.ts';
import { fmtDateTime, fmtInr } from '@/lib/format.ts';
import { AiSettings, Alerts, Members, ProjectKeys } from './forms.tsx';

export const metadata = { title: 'Settings' };

const SECTIONS = [
  { key: 'general', label: 'General' }, { key: 'members', label: 'Members & roles' }, { key: 'projects', label: 'Projects & keys' },
  { key: 'alerts', label: 'Alerts' }, { key: 'ai', label: 'AI' }, { key: 'uptime', label: 'Uptime monitors' }, { key: 'audit', label: 'Audit log' }
] as const;

export default async function SettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await pageContext();
  const raw = sp1((await searchParams).section) ?? 'general';
  const section = SECTIONS.some((s) => s.key === raw) ? raw : 'general';
  const { state } = await getDeps();
  const settings = await state.getOrgSettings(ctx.orgId);

  let body: React.ReactNode = null;
  if (section === 'general') {
    body = (
      <section className="card">
        <div className="col"><span className="small muted" style={{ fontSize: 13 }}>Organization</span><span className="num" style={{ fontSize: 26 }}>{ctx.orgName}</span></div>
        <div className="kv"><span className="muted">Plan</span><span>{settings.plan[0].toUpperCase() + settings.plan.slice(1)} · beta, no billing yet</span></div>
        <div className="kv"><span className="muted">Data region</span><span>{settings.region === 'in' ? 'India' : settings.region.toUpperCase()} · fixed at creation</span></div>
        <div className="kv"><span className="muted">Your role</span><span>{ctx.role}</span></div>
        <div className="kv"><span className="muted">Organization id</span><span className="mono small">{ctx.orgId}</span></div>
      </section>
    );
  } else if (section === 'members') {
    const [members, invitations] = await Promise.all([listMembers(ctx.orgId), ctx.isAdmin ? listInvitations(ctx.orgId) : Promise.resolve([])]);
    body = <Members members={members} invitations={invitations} me={ctx.userId} myRole={ctx.role} />;
  } else if (section === 'projects') {
    const projects = await state.listProjects(ctx.orgId);
    const keys = await Promise.all(projects.map((p) => state.listKeys(ctx.orgId, p.id)));
    body = <ProjectKeys isAdmin={ctx.isAdmin} projects={projects.map((p, i) => ({ id: p.id, name: p.name, platform: p.platform, keys: keys[i] }))} />;
  } else if (section === 'alerts') {
    const [channels, rules, projects] = await Promise.all([channelViews(ctx.orgId), state.listAlertRules(ctx.orgId), state.listProjects(ctx.orgId)]);
    body = <Alerts isAdmin={ctx.isAdmin} channels={channels} rules={rules} projects={projects.map((p) => ({ id: p.id, name: p.name }))} />;
  } else if (section === 'ai') {
    body = <AiSettings isAdmin={ctx.isAdmin} enabled={settings.aiEnabled} cap={settings.aiMonthlyCapInr} spend={settings.aiSpendInrMonth} month={settings.aiSpendMonth} />;
  } else if (section === 'uptime') {
    const monitors = await state.listUptimeMonitors(ctx.orgId);
    body = (
      <section className="card">
        <div className="card-head"><h2 className="h2">Uptime monitors</h2><Link href="/uptime" className="btn sm primary">Open uptime</Link></div>
        {monitors.length === 0 ? <span className="muted">No monitors.</span> : monitors.map((m) => <div key={m.id} className="kv"><span>{m.name}</span><span className="muted wrap-any">{m.url} · {m.lastStatus}</span></div>)}
      </section>
    );
  } else if (section === 'audit') {
    const entries = ctx.isAdmin ? await state.listAudit(ctx.orgId, 200) : [];
    const names = Object.fromEntries((await listMembers(ctx.orgId)).map((m) => [m.userId, m.name]));
    body = !ctx.isAdmin ? <section className="card"><span className="muted">Only owners and admins can read the audit log.</span></section> : (
      <section className="card table">
        <div className="card-pad"><h2 className="h2">Audit log</h2></div>
        {entries.length === 0 ? <div className="empty">Nothing recorded yet.</div> : (
          <table className="t" style={{ minWidth: 720 }}>
            <thead><tr><th scope="col">When (IST)</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Details</th></tr></thead>
            <tbody>{entries.map((e, i) => (
              <tr key={i}>
                <td style={{ fontSize: 13 }}>{fmtDateTime(e.at)}</td>
                <td style={{ fontSize: 13 }}>{names[e.actorId] ?? e.actorId}</td>
                <td className="mono small">{e.action}</td>
                <td className="mono small wrap-any">{e.target}</td>
                <td className="mono small wrap-any muted">{JSON.stringify(e.meta ?? {}).slice(0, 200)}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
    );
  }

  return (
    <main className="main">
      <h1 className="h1">Settings</h1>
      <div className="row" style={{ alignItems: 'flex-start', gap: 20 }}>
        <nav aria-label="Settings sections" className="settings-nav">
          {SECTIONS.map((s) => <Link key={s.key} href={`/settings?section=${s.key}`} className={s.key === section ? 'on' : ''} aria-current={s.key === section ? 'page' : undefined}>{s.label}</Link>)}
        </nav>
        <div className="col" style={{ flex: '999 1 520px', minWidth: 0, gap: 18 }}>
          {body}
          {section === 'ai' ? <span className="small muted">Spend this month: {fmtInr(settings.aiSpendInrMonth)}.</span> : null}
        </div>
      </div>
    </main>
  );
}
