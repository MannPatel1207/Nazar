// Process-wide store wiring. One instance per process (kept on globalThis so Next's dev reloads and
// its separate module layers share the same PGlite database instead of opening it twice).

import { PgBlobs, PgEvents, PgStateStore, R2S3Blobs, TinybirdEvents, neonSql } from '../../../../../packages/stores/src/index.ts';
import type { BlobStore, EventAppender, EventQuery, StateStore, Issue } from '../../../../../packages/stores/src/index.ts';
import type { MemoryEvents } from '../../../../../packages/stores/src/index.ts';
import { handle } from '../../../../../services/ingest-worker/src/handler.ts';
import type { Deps as IngestDeps, IndexedStatus, IssueSeenJob } from '../../../../../services/ingest-worker/src/handler.ts';
import { handleIssueSeen } from '../../../../../services/jobs/src/index.ts';
import type { AiDeps } from '../../../../../packages/ai/src/index.ts';
import { appDatabaseUrl, appUrl, dataDir, encKey, env, ingestHere, isLocalMode, required, schemaSql, useR2, useTinybird } from './env.ts';
import { log } from './log.ts';
import { sendMail } from './mail.ts';

export interface PgliteDb {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
  exec(sql: string): Promise<unknown>;
  transaction<T>(fn: (tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// Ingest served by this app (local mode, and production without a Cloudflare ingest Worker):
// the real handler, with issue jobs run inline instead of on a queue.
export interface InlineRuntime {
  index: IssueIndexCache;
  ingest(req: Request): Promise<Response>;
  runJob(job: IssueSeenJob): Promise<void>;
}

export interface LocalRuntime extends InlineRuntime {
  db: PgliteDb;
  memEvents: MemoryEvents;
}

export interface AppDeps {
  mode: 'local' | 'production';
  state: StateStore;
  events: EventQuery & EventAppender;
  blobs: BlobStore;
  encKey: string;
  local: LocalRuntime | null;
  inline: InlineRuntime | null;
  backends: { events: 'tinybird' | 'postgres' | 'memory'; blobs: 'r2' | 'postgres' | 'files'; ingest: 'here' | 'worker' };
}

// Which issues are open/resolved/ignored, so ingest only runs the issue job when needed. Local: kept
// forever. Production: each serverless instance caches for a short time, then asks the job again
// (the job's upsert is idempotent), so a status change made on another instance is seen within ttlMs.
export class IssueIndexCache {
  private m = new Map<string, { s: IndexedStatus; at: number }>();
  private ttlMs: number;
  constructor(ttlMs = Infinity) { this.ttlMs = ttlMs; }
  get(key: string): IndexedStatus | undefined {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (Date.now() - e.at > this.ttlMs) { this.m.delete(key); return undefined; }
    return e.s;
  }
  set(key: string, s: IndexedStatus): void {
    if (this.m.size > 50_000) this.m.clear();
    this.m.set(key, { s, at: Date.now() });
  }
}

const KEY = Symbol.for('nazar.web.deps');
type G = typeof globalThis & { [KEY]?: Promise<AppDeps> };

export function getDeps(): Promise<AppDeps> {
  const g = globalThis as G;
  if (!g[KEY]) {
    g[KEY] = (isLocalMode() ? createLocal() : createProduction()).catch((e) => { delete g[KEY]; throw e; });
  }
  return g[KEY]!;
}

// Tests close and reset between files.
export async function resetDepsForTests(): Promise<void> {
  const g = globalThis as G;
  const d = g[KEY];
  delete g[KEY];
  if (d) { const deps = await d.catch(() => null); await deps?.local?.db.close().catch(() => {}); }
}

async function createProduction(): Promise<AppDeps> {
  const neon = await import('@neondatabase/serverless');
  const sql = await neonSql(appDatabaseUrl(), neon);
  const state = new PgStateStore(sql);
  const events = useTinybird()
    ? new TinybirdEvents({
        baseUrl: process.env.TINYBIRD_URL ?? 'https://api.tinybird.co',
        workspaceId: required('TINYBIRD_WORKSPACE_ID'),
        adminToken: required('TINYBIRD_ADMIN_TOKEN'),
        appendToken: process.env.TINYBIRD_APPEND_TOKEN
      })
    : new PgEvents(sql);
  const blobs = useR2()
    ? new R2S3Blobs({
        accountId: required('R2_ACCOUNT_ID'),
        bucket: required('R2_BUCKET'),
        accessKeyId: required('R2_ACCESS_KEY_ID'),
        secretAccessKey: required('R2_SECRET_ACCESS_KEY')
      })
    : new PgBlobs(sql);
  const key = encKey();
  const inline = ingestHere() ? makeInline(state, events, key, new IssueIndexCache(60_000)) : null;
  return {
    mode: 'production', state, events, blobs, encKey: key, local: null, inline,
    backends: { events: useTinybird() ? 'tinybird' : 'postgres', blobs: useR2() ? 'r2' : 'postgres', ingest: inline ? 'here' : 'worker' }
  };
}

function makeInline(state: StateStore, events: EventAppender, key: string, index: IssueIndexCache): InlineRuntime {
  const jobDeps = {
    state, encKey: key, dashboardUrl: appUrl(), log, hmacSecret: env.webhookHmacSecret, resendApiKey: env.resendApiKey || undefined, emailFrom: env.emailFrom, sendEmail: sendMail,
    index: { set: async (projectId: string, fp: string, s: IndexedStatus) => { index.set(`${projectId}:${fp}`, s); } },
    // Triage runs after the response so ingest stays fast; failures are logged only.
    onTriage: async (issue: Issue) => { background(() => runTriage(issue.orgId, issue.id), 'triage failed', issue.id); }
  };
  const runJob = async (job: IssueSeenJob) => { await handleIssueSeen(job, jobDeps); };
  const ingestDeps: IngestDeps = {
    now: () => new Date(),
    log,
    keys: { get: (k) => state.lookupKey(k) },
    events: { append: (rows) => events.append(rows) },
    issues: { status: async (projectId, fp) => index.get(`${projectId}:${fp}`) ?? null },
    jobs: { enqueue: runJob }
  };
  return { index, ingest: (req) => handle(req, ingestDeps), runJob };
}

// Inside a request, Next's after() keeps the serverless function alive until the work finishes.
// Outside one (scripts, tests) it throws, so fall back to a detached promise.
function background(fn: () => Promise<unknown>, msg: string, id: string) {
  const run = () => fn().catch((e) => log(msg, { id, error: String(e) }));
  import('next/server').then(({ after }) => {
    try { after(run); } catch { void run(); }
  }).catch(() => { void run(); });
}

async function createLocal(): Promise<AppDeps> {
  if (process.env.NODE_ENV === 'production' && process.env.VERCEL) throw new Error('local mode refuses to run on Vercel; set DATABASE_URL');
  const { createLocalStores } = await import('../../../../../packages/stores/src/local.ts');
  const { db, state, events, blobs } = await createLocalStores(dataDir(), schemaSql());
  const key = encKey();
  const inline = makeInline(state, events, key, new IssueIndexCache());
  const local: LocalRuntime = { ...inline, db: db as unknown as PgliteDb, memEvents: events };
  log('local mode', { dataDir: dataDir() });
  return { mode: 'local', state, events, blobs, encKey: key, local, inline: local, backends: { events: 'memory', blobs: 'files', ingest: 'here' } };
}

export async function aiDeps(): Promise<AiDeps> {
  const d = await getDeps();
  return { state: d.state, events: d.events, anthropicApiKey: env.anthropicApiKey, encKey: d.encKey, dashboardUrl: appUrl(), model: env.aiModel };
}

async function runTriage(orgId: string, issueId: string) {
  const { triageIssue } = await import('../../../../../packages/ai/src/index.ts');
  return triageIssue(await aiDeps(), orgId, issueId);
}

// Keeps the ingest issue index in step when a user changes an issue's status.
// Production: the jobs Worker owns the KV index. Local: the in-memory map above.
export async function publishIssueStatus(issue: Pick<Issue, 'projectId' | 'fingerprint' | 'status'>): Promise<void> {
  const status: IndexedStatus = issue.status === 'unresolved' ? 'open' : issue.status;
  const d = await getDeps();
  if (d.inline) { d.inline.index.set(`${issue.projectId}:${issue.fingerprint}`, status); return; }
  await internalPost('/internal/issue-status', { projectId: issue.projectId, fingerprint: issue.fingerprint, status });
}

// Drops a key from the ingest Worker's KV cache after it changes (deactivate, allowlists).
export async function invalidateKey(publicKey: string): Promise<void> {
  const d = await getDeps();
  if (d.inline) return; // ingest served here reads Postgres directly, nothing cached
  await internalPost('/internal/key/invalidate', { publicKey });
}

async function internalPost(pathname: string, body: unknown): Promise<void> {
  if (!env.jobsUrl || !env.internalSecret) { log('JOBS_URL or INTERNAL_SECRET not set; skipped', { pathname }); return; }
  try {
    const res = await fetch(env.jobsUrl + pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.internalSecret}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) log('jobs internal call failed', { pathname, status: res.status });
  } catch (e) {
    log('jobs internal call failed', { pathname, error: String(e) });
  }
}
