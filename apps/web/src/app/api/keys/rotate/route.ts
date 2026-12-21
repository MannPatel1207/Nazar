import { z } from 'zod';
import { json, orgRoute, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { HttpError } from '@/lib/server/context.ts';

// Rotation = issue a second key for the project with the same origin/bundle/retention settings.
// The old key keeps working until an admin deactivates it, so apps can roll over without dropping events.
export const POST = orgRoute({ role: 'admin' }, async (ctx, req) => {
  const { projectId } = await readJson(req, z.object({ projectId: z.string().max(64) }));
  const { state } = await getDeps();
  if (!(await state.listProjects(ctx.orgId)).some((p) => p.id === projectId)) throw new HttpError(404, 'not_found');
  return json({ key: await state.createKey(ctx.orgId, projectId, ctx.userId) }, 201);
});
