import { Sidebar } from '@/components/Sidebar.tsx';
import { pageContext } from '@/lib/server/page.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { listUserOrgs } from '@/lib/server/members.ts';

export const dynamic = 'force-dynamic';

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  const ctx = await pageContext();
  const d = await getDeps();
  const [orgs, settings, open] = await Promise.all([
    listUserOrgs(ctx.userId),
    d.state.getOrgSettings(ctx.orgId),
    d.state.listIssues(ctx.orgId, { status: 'unresolved', limit: 100 })
  ]);
  const dayAgo = Date.now() - 86_400_000;
  const newIssues = open.filter((i) => Date.parse(i.firstSeen) >= dayAgo).length;
  return (
    <div className="shell">
      <div className="shell-side">
        <Sidebar orgId={ctx.orgId} orgs={orgs} userName={ctx.userName} role={ctx.role} newIssues={newIssues}
          plan={settings.plan} aiEnabled={settings.aiEnabled} aiSpend={settings.aiSpendInrMonth} aiCap={settings.aiMonthlyCapInr} local={d.mode === 'local'} />
      </div>
      {children}
    </div>
  );
}
