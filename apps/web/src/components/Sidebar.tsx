import Link from 'next/link';
import { ICON, Icon, Logo } from './icons.tsx';
import { NavLinks, type NavItem } from './NavLinks.tsx';
import { OrgSwitcher } from './OrgSwitcher.tsx';
import { SignOutButton } from './SignOutButton.tsx';
import { fmtInr, initials } from '@/lib/format.ts';

export function Sidebar(props: {
  orgId: string; orgs: { id: string; name: string }[]; userName: string; role: string; newIssues: number;
  plan: string; aiEnabled: boolean; aiSpend: number; aiCap: number; local: boolean;
}) {
  const monitor: NavItem[] = [
    { href: '/', label: 'Overview', icon: ICON.overview, exact: true },
    { href: '/issues', label: 'Issues', icon: ICON.issues, badge: props.newIssues ? `${props.newIssues} new` : '' },
    { href: '/releases', label: 'Releases', icon: ICON.releases },
    { href: '/ask', label: 'Ask Nazar', icon: ICON.ask },
    { href: '', label: 'Performance', icon: ICON.perf, soon: true },
    { href: '', label: 'Replays', icon: ICON.replays, soon: true },
    { href: '/uptime', label: 'Uptime', icon: ICON.uptime },
    { href: '', label: 'Logs', icon: ICON.logs, soon: true }
  ];
  const workspace: NavItem[] = [
    { href: '/connections', label: 'MCP connections', icon: ICON.connections },
    { href: '/onboarding', label: 'Add a project', icon: ICON.add },
    { href: '/settings', label: 'Settings & alerts', icon: ICON.settings }
  ];
  const aiPct = props.aiCap > 0 ? Math.min(100, (props.aiSpend / props.aiCap) * 100) : 0;
  return (
    <nav aria-label="Main" className="side">
      <Link href="/" className="brand"><Logo /><span>Nazar</span></Link>
      <OrgSwitcher orgId={props.orgId} orgs={props.orgs} sub={`${props.local ? 'local mode' : 'production'} · India`} />
      <div className="nav-group">
        <span className="nav-label">Monitor</span>
        <NavLinks items={monitor} />
      </div>
      <div className="nav-group">
        <span className="nav-label">Workspace</span>
        <NavLinks items={workspace} />
      </div>
      <div className="usage">
        <div className="row between small"><span className="muted">{props.plan[0].toUpperCase() + props.plan.slice(1)} plan · AI spend</span><b>{props.aiEnabled ? `${Math.round(aiPct)}%` : 'off'}</b></div>
        <div className="track"><div className="fill" style={{ width: `${props.aiEnabled ? aiPct : 0}%`, background: aiPct > 85 ? 'var(--amber)' : undefined }} /></div>
        <span className="muted">{props.aiEnabled ? `${fmtInr(props.aiSpend)} of ${fmtInr(props.aiCap, 0)} this month` : 'AI is off for this org'}</span>
      </div>
      <div className="me">
        <span className="avatar lg">{initials(props.userName)}</span>
        <div className="me-text"><b>{props.userName}</b><span className="muted small">{props.role[0].toUpperCase() + props.role.slice(1)}</span></div>
        <SignOutButton />
      </div>
    </nav>
  );
}
