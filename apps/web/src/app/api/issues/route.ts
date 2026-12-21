import { json, orgRoute } from '@/lib/server/api.ts';
import { listIssueRows } from '@/lib/server/data.ts';
import { issueListQuery } from '@/lib/server/schemas.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx, req) => {
  const q = issueListQuery.parse(Object.fromEntries(new URL(req.url).searchParams));
  const { rows, nextBefore } = await listIssueRows(ctx, {
    tab: q.tab, projectId: q.project, minLevel: q.level, release: q.release, q: q.q, before: q.before, assignee: q.assignee, limit: q.limit
  });
  return json({ issues: rows.map((r) => ({ ...r.issue, projectName: r.projectName, events: r.events, users: r.users, lastSeen: r.lastSeen, assigneeName: r.assigneeName })), nextBefore });
});
