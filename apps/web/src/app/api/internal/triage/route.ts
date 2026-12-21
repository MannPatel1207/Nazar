// Called by the jobs Worker for new/regressed issues when the org has AI on. Bearer INTERNAL_SECRET.
import { z } from 'zod';
import { errorResponse, json, readJson } from '@/lib/server/api.ts';
import { aiDeps } from '@/lib/server/deps.ts';
import { requireInternalSecret } from '@/lib/server/security.ts';
import { log } from '@/lib/server/log.ts';

const body = z.object({ orgId: z.string().min(1).max(64), issueId: z.string().regex(/^[0-9a-f-]{36}$/i) });

export async function POST(req: Request): Promise<Response> {
  try {
    requireInternalSecret(req);
    const { orgId, issueId } = await readJson(req, body);
    try {
      const { triageIssue } = await import('../../../../../../../packages/ai/src/index.ts');
      const r = await triageIssue(await aiDeps(), orgId, issueId);
      return json({ status: r.status, traceId: r.traceId });
    } catch (e) {
      log('triage failed', { orgId, issueId, error: String(e) });
      return json({ error: 'triage_failed' }, 502);
    }
  } catch (e) {
    return errorResponse(e);
  }
}
