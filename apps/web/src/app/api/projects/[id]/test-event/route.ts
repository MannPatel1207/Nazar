import { json, orgRoute } from '@/lib/server/api.ts';
import { sendTestEvent } from '@/lib/server/test-event.ts';

export const POST = orgRoute<{ id: string }>({ role: 'member' }, async (ctx, _req, { id }) => {
  return json(await sendTestEvent(ctx, id));
});
