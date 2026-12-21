import { json, orgRoute } from '@/lib/server/api.ts';
import { getIssueEvents } from '@/lib/server/data.ts';

export const GET = orgRoute<{ id: string }>({ role: 'member' }, async (ctx, req, { id }) => {
  const sp = new URL(req.url).searchParams;
  const offset = Math.max(0, Number(sp.get('offset') ?? '0') || 0);
  const limit = Math.min(50, Math.max(1, Number(sp.get('limit') ?? '20') || 20));
  const { events } = await getIssueEvents(ctx, id, offset, limit);
  return json({ events, offset, limit, next: events.length === limit ? offset + limit : null });
});
