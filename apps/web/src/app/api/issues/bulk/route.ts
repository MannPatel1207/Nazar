import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { applyIssueAction, assignIssue } from '@/lib/server/data.ts';
import { bulkIssues } from '@/lib/server/schemas.ts';
import { HttpError } from '@/lib/server/context.ts';

// Members may resolve, ignore and assign (member = read + resolve/assign/ask).
export const POST = orgRoute({ role: 'member' }, async (ctx, req) => {
  const body = await readJson(req, bulkIssues);
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of body.ids) {
    try {
      if (body.action) await applyIssueAction(ctx, id, body.action);
      if (body.assigneeId !== undefined) await assignIssue(ctx, id, body.assigneeId);
      results.push({ id, ok: true });
    } catch (e) {
      results.push({ id, ok: false, error: e instanceof HttpError ? e.code : 'internal' });
    }
  }
  return json({ results, updated: results.filter((r) => r.ok).length });
});
