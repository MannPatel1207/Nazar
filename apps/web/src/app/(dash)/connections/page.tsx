import Link from 'next/link';
import { pageContext, sp1, type SearchParams } from '@/lib/server/page.ts';
import { connectionViews, tokenViews } from '@/lib/server/views.ts';
import { listMembers } from '@/lib/server/members.ts';
import { env } from '@/lib/server/env.ts';
import { McpServers } from './McpServers.tsx';
import { ApiTokens } from './ApiTokens.tsx';

export const metadata = { title: 'MCP connections' };

// Read-only at launch (ADR 0004); write tools come later behind an extra scope and confirmation.
const NAZAR_TOOLS: [string, 0 | 1 | 2][] = [
  ['search_issues', 0], ['get_issue', 0], ['get_event', 0], ['get_release_health', 0], ['query_metrics', 0],
  ['resolve_issue', 1], ['assign_issue', 1], ['pause_rollout', 2]
];

export default async function ConnectionsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await pageContext();
  const tab = sp1((await searchParams).tab) === 'out' ? 'out' : 'in';
  const [conns, tokens, members] = await Promise.all([
    connectionViews(ctx.orgId),
    ctx.isAdmin ? tokenViews(ctx.orgId) : Promise.resolve([]),
    listMembers(ctx.orgId)
  ]);
  const names = Object.fromEntries(members.map((m) => [m.userId, m.name]));
  return (
    <main className="main" style={{ gap: 22 }}>
      <div className="col g8">
        <h1 className="h1">MCP connections</h1>
        <span className="sub" style={{ maxWidth: 760 }}>Connect your tools so Ask Nazar can search them, and connect your AI tools to Nazar. Tokens are encrypted at rest and can be revoked at any time.</span>
      </div>
      <div role="tablist" aria-label="Connection direction" className="seg lg" style={{ alignSelf: 'flex-start' }}>
        <Link role="tab" aria-selected={tab === 'in'} href="/connections" className={tab === 'in' ? 'on' : ''}>Tools Ask Nazar can use</Link>
        <Link role="tab" aria-selected={tab === 'out'} href="/connections?tab=out" className={tab === 'out' ? 'on' : ''}>Use Nazar from your AI tools</Link>
      </div>

      {tab === 'in' ? (
        <McpServers connections={conns.map((c) => ({ ...c, addedBy: names[c.userId] ?? 'Former member' }))} isAdmin={ctx.isAdmin} />
      ) : (
        <div className="col g16">
          <section className="card ai">
            <h2 className="h2">Your Nazar MCP server</h2>
            <span className="text2" style={{ fontSize: 13 }}>Add this URL to Claude, Cursor or any MCP client, with an API token from below as the bearer token.</span>
            {env.mcpPublicUrl
              ? <code className="secret-once" style={{ borderColor: 'var(--line-3)' }}>{env.mcpPublicUrl}</code>
              : <div className="notice warn">MCP_PUBLIC_URL is not set on this deployment, so there is no server URL to show yet.</div>}
            <div className="row small muted" style={{ fontSize: 13 }}>
              <span>Read-only at launch</span><span>Scoped to {ctx.orgName}</span><span>Every call written to the audit log</span>
            </div>
          </section>
          {ctx.isAdmin ? <ApiTokens tokens={tokens.map((t) => ({ ...t, userName: names[t.userId] ?? 'Former member' }))} /> : (
            <section className="card"><span className="muted">Only owners and admins can create or revoke API tokens.</span></section>
          )}
          <section className="card tight">
            <h2 className="h2">Tools your AI clients get</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8 }}>
              {NAZAR_TOOLS.map(([n, w]) => (
                <div key={n} className="row between center inset" style={{ padding: '8px 10px', borderRadius: 8 }}>
                  <span className="mono small">{n}</span>
                  <span className={`chip${w === 1 ? ' w' : w === 2 ? ' a' : ''}`} style={{ fontSize: 11 }}>{w === 0 ? 'read' : w === 1 ? 'write · later' : 'admin · later'}</span>
                </div>
              ))}
            </div>
            <span className="small muted">Text from crash reports is marked as untrusted before it reaches the AI client.</span>
          </section>
        </div>
      )}
    </main>
  );
}
