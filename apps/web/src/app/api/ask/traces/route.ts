import { json, orgRoute } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';

export const GET = orgRoute({ role: 'member' }, async (ctx) => {
  const { state } = await getDeps();
  const traces = await state.listTraces(ctx.orgId, 30);
  return json({ traces: traces.map((t) => ({ id: t.id, kind: t.kind, question: t.question, model: t.model, costInr: t.costInr, createdAt: t.createdAt })) });
});
