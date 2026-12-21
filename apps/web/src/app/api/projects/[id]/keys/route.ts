import { json, orgRoute } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { HttpError } from '@/lib/server/context.ts';

export const GET = orgRoute<{ id: string }>({ role: 'member' }, async (ctx, _req, { id }) => {
  const { state } = await getDeps();
  const projects = await state.listProjects(ctx.orgId);
  if (!projects.some((p) => p.id === id)) throw new HttpError(404, 'not_found');
  return json({ keys: await state.listKeys(ctx.orgId, id) });
});
