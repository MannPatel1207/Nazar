// Cloudflare Worker (free plan): consumes the issue-jobs queue, runs uptime checks on a cron
// trigger, and serves two internal endpoints for the ingest Worker and the dashboard.
// Neon is reached over HTTP, so nothing stays connected.

import { PgStateStore, TinybirdEvents, neonSql } from '../../../packages/stores/src/index.ts';
import type { KeyRecord } from '../../../packages/stores/src/index.ts';
import type { IssueSeenJob, IndexedStatus } from '../../ingest-worker/src/handler.ts';
import { handleIssueSeen } from './issue-seen.ts';
import { runUptimeChecks } from './uptime.ts';

interface KVNamespace { put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void>; delete(k: string): Promise<void> }
interface Message<T> { body: T; ack(): void; retry(opts?: { delaySeconds?: number }): void }
interface MessageBatch<T> { messages: Message<T>[] }

export interface Env {
  DATABASE_URL: string;       // Neon, role nazar_app (secret)
  ENC_KEY: string;            // 32-byte base64 AES key (secret)
  INTERNAL_SECRET: string;    // shared with ingest Worker and dashboard (secret)
  DASHBOARD_URL: string;
  TINYBIRD_URL: string;
  TINYBIRD_WORKSPACE_ID: string;
  TINYBIRD_APPEND_TOKEN: string;  // uptime rows (secret)
  RESEND_API_KEY?: string;
  WEBHOOK_HMAC_SECRET?: string;
  TRIAGE_URL?: string;        // dashboard /api/internal/triage (AI runs on Vercel, not here)
  KEYS: KVNamespace;
  ISSUES: KVNamespace;
}

const log = (msg: string, data?: Record<string, unknown>) => console.log(JSON.stringify({ msg, ...data }));

async function deps(env: Env) {
  const state = new PgStateStore(await neonSql(env.DATABASE_URL));
  return {
    state, encKey: env.ENC_KEY, dashboardUrl: env.DASHBOARD_URL, resendApiKey: env.RESEND_API_KEY, hmacSecret: env.WEBHOOK_HMAC_SECRET, log,
    index: { set: (p: string, fp: string, s: IndexedStatus) => env.ISSUES.put(`fp:${p}:${fp}`, s) },
    events: new TinybirdEvents({ baseUrl: env.TINYBIRD_URL, workspaceId: env.TINYBIRD_WORKSPACE_ID, appendToken: env.TINYBIRD_APPEND_TOKEN }),
    onTriage: env.TRIAGE_URL ? async (issue: { orgId: string; id: string }) => {
      const res = await fetch(env.TRIAGE_URL!, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.INTERNAL_SECRET}` }, body: JSON.stringify({ orgId: issue.orgId, issueId: issue.id }) });
      if (!res.ok) throw new Error(`triage ${res.status}`);
    } : undefined
  };
}

// Constant-time comparison for the shared secret.
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function internal(req: Request, env: Env, getDeps = () => deps(env)): Promise<Response> {
  const url = new URL(req.url);
  if (req.method !== 'POST') return new Response('not found', { status: 404 });
  const auth = req.headers.get('authorization') ?? '';
  if (!env.INTERNAL_SECRET || !safeEqual(auth, `Bearer ${env.INTERNAL_SECRET}`)) return new Response('unauthorized', { status: 401 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return new Response('bad request', { status: 400 });

  if (url.pathname === '/internal/key') {
    const d = await getDeps();
    const rec: KeyRecord | null = await d.state.lookupKey(String(body.publicKey ?? ''));
    return Response.json(rec);
  }
  if (url.pathname === '/internal/key/invalidate') {
    await env.KEYS.delete('key:' + String(body.publicKey ?? ''));
    return Response.json({ ok: true });
  }
  if (url.pathname === '/internal/issue-status') {
    const status = String(body.status);
    if (!['open', 'resolved', 'ignored'].includes(status)) return new Response('bad status', { status: 400 });
    await env.ISSUES.put(`fp:${String(body.projectId)}:${String(body.fingerprint)}`, status);
    return Response.json({ ok: true });
  }
  return new Response('not found', { status: 404 });
}

export default {
  fetch: (req: Request, env: Env) => internal(req, env),

  async queue(batch: MessageBatch<IssueSeenJob>, env: Env): Promise<void> {
    const d = await deps(env);
    for (const m of batch.messages) {
      try { await handleIssueSeen(m.body, d); m.ack(); }
      catch (e) { log('issue job failed', { error: String(e), fp: m.body.fingerprint }); m.retry({ delaySeconds: 30 }); }
    }
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    const d = await deps(env);
    const r = await runUptimeChecks(d);
    log('uptime run', r);
  }
};
