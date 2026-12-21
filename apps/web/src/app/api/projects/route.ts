import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { createProject } from '@/lib/server/schemas.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx) => {
  const { state } = await getDeps();
  return json({ projects: await state.listProjects(ctx.orgId) });
});

export const POST = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const body = await readJson(req, createProject);
  const { state } = await getDeps();
  const { project, key } = await state.createProject(ctx.orgId, body, ctx.userId);
  return json({ project, key }, 201);
});
