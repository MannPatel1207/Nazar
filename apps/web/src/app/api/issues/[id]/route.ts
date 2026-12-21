import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { applyIssueAction, assignIssue, getIssueDetail } from '@/lib/server/data.ts';
import { issuePatch } from '@/lib/server/schemas.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { HttpError } from '@/lib/server/context.ts';

export const GET = orgRoute<{ id: string }>({ role: 'member' }, async (ctx, _req, { id }) => {
  return json(await getIssueDetail(ctx, id));
});

export const PATCH = orgRoute<{ id: string }>({ role: 'member' }, async (ctx, req, { id }) => {
  const body = await readJson(req, issuePatch);
  const { state } = await getDeps();
  if (!(await state.getIssue(ctx.orgId, id))) throw new HttpError(404, 'not_found');
  let issue = body.action ? await applyIssueAction(ctx, id, body.action) : null;
  if (body.assigneeId !== undefined) issue = await assignIssue(ctx, id, body.assigneeId);
  return json({ issue });
});
