// Cloudflare Workers entry. Bindings are declared in wrangler.toml. Free-tier services only:
// Workers KV (keys, issue status), Cloudflare Queues (issue jobs), Tinybird Events API (events).
// Keys are cached in KV; on a KV miss the Neon lookup runs once and fills the cache.

import { handle } from './handler.ts';
import type { Deps, EventRow, IndexedStatus, IssueSeenJob, KeyRecord } from './handler.ts';

interface KVNamespace {
  get(key: string, type: 'json'): Promise<unknown>;
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}
interface Queue<T> { send(body: T): Promise<void> }

export interface Env {
  KEYS: KVNamespace;          // "key:<publicKey>" -> KeyRecord (cached 10 min; "none" for unknown keys)
  ISSUES: KVNamespace;        // "fp:<projectId>:<fingerprint>" -> open | resolved | ignored
  ISSUE_JOBS: Queue<IssueSeenJob>;
  TINYBIRD_URL: string;
  TINYBIRD_TOKEN: string;     // append-only token (secret)
  TINYBIRD_DATASOURCE: string;
  KEY_LOOKUP_URL?: string;    // dashboard internal endpoint for KV misses
  INTERNAL_SECRET?: string;   // shared secret for that endpoint (secret)
}

async function lookupKey(env: Env, publicKey: string): Promise<KeyRecord | null> {
  const cached = await env.KEYS.get('key:' + publicKey, 'json') as KeyRecord | 'none' | null;
  if (cached === 'none') return null;
  if (cached) return cached;
  if (!env.KEY_LOOKUP_URL || !env.INTERNAL_SECRET) return null;
  const res = await fetch(env.KEY_LOOKUP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.INTERNAL_SECRET}` },
    body: JSON.stringify({ publicKey })
  });
  if (!res.ok) throw new Error(`key lookup ${res.status}`);
  const rec = (await res.json()) as KeyRecord | null;
  await env.KEYS.put('key:' + publicKey, JSON.stringify(rec ?? 'none'), { expirationTtl: 600 });
  return rec;
}

function deps(env: Env): Deps {
  return {
    now: () => new Date(),
    log: (msg, data) => console.log(JSON.stringify({ msg, ...data })),
    keys: { get: (k) => lookupKey(env, k) },
    issues: { status: async (projectId, fp) => (await env.ISSUES.get(`fp:${projectId}:${fp}`)) as IndexedStatus | null },
    jobs: { enqueue: (job) => env.ISSUE_JOBS.send(job) },
    events: {
      async append(rows: EventRow[]) {
        const res = await fetch(`${env.TINYBIRD_URL}/v0/events?name=${encodeURIComponent(env.TINYBIRD_DATASOURCE)}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${env.TINYBIRD_TOKEN}` },
          body: rows.map((r) => JSON.stringify(r)).join('\n')
        });
        if (!res.ok) throw new Error(`tinybird ${res.status}`);
      }
    }
  };
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, deps(env));
  }
};
