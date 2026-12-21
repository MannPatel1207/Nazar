import { json, orgRoute } from '@/lib/server/api.ts';
import { getReleases } from '@/lib/server/data.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx, req) => {
  const project = new URL(req.url).searchParams.get('project') ?? undefined;
  return json({ releases: await getReleases(ctx, project?.slice(0, 64)) });
});
