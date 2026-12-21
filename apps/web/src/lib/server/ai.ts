// Ask Nazar glue: AI opt-in check, per-user rate limit, and graceful failure while packages/ai is
// still being built (it throws "not implemented yet" today).

import type { AskResult } from '../../../../../packages/ai/src/index.ts';
import { aiDeps, getDeps } from './deps.ts';
import type { OrgContext } from './context.ts';
import { rateLimit } from './ratelimit.ts';
import { log } from './log.ts';

export const ASK_LIMIT = { max: 10, windowMs: 60_000 };

export async function runAsk(ctx: OrgContext, question: string, history: { role: 'user' | 'assistant'; content: string }[]):
  Promise<{ status: number; body: unknown; headers?: Record<string, string> }> {
  const rl = rateLimit(`ask:${ctx.userId}`, ASK_LIMIT.max, ASK_LIMIT.windowMs);
  if (!rl.ok) return { status: 429, body: { error: 'rate_limited', retryAfter: rl.retryAfter }, headers: { 'retry-after': String(rl.retryAfter) } };

  const { state } = await getDeps();
  const settings = await state.getOrgSettings(ctx.orgId);
  if (!settings.aiEnabled) return { status: 409, body: { error: 'ai_disabled' } };
  if (settings.aiSpendInrMonth >= settings.aiMonthlyCapInr) return { status: 409, body: { error: 'cap_reached' } };

  try {
    const { ask } = await import('../../../../../packages/ai/src/index.ts');
    const r: AskResult = await ask(await aiDeps(), { orgId: ctx.orgId, userId: ctx.userId, question, history });
    if (r.status === 'ai_disabled' || r.status === 'cap_reached') return { status: 409, body: { error: r.status } };
    if (r.status === 'error') return { status: 502, body: { ...r, error: 'ai_error', message: r.answer || 'Ask Nazar could not answer right now.' } };
    return { status: 200, body: r };
  } catch (e) {
    log('ask failed', { org: ctx.orgId, error: String(e) });
    const message = e instanceof Error && /not implemented/i.test(e.message)
      ? 'Ask Nazar is not available yet on this deployment (the AI package is still being built).'
      : 'Ask Nazar could not answer right now. Try again in a minute.';
    return { status: 502, body: { error: 'ai_unavailable', message } };
  }
}
