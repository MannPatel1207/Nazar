// Process-wide store wiring. One instance per process (kept on globalThis so Next's dev reloads and
// its separate module layers share the same PGlite database instead of opening it twice).

import { PgStateStore, R2S3Blobs, TinybirdEvents, neonSql } from '../../../../../packages/stores/src/index.ts';
import type { BlobStore, EventQuery, StateStore, Issue } from '../../../../../packages/stores/src/index.ts';
import type { MemoryEvents } from '../../../../../packages/stores/src/index.ts';
import { handle } from '../../../../../services/ingest-worker/src/handler.ts';
import type { Deps as IngestDeps, IndexedStatus, IssueSeenJob } from '../../../../../services/ingest-worker/src/handler.ts';
import { handleIssueSeen } from '../../../../../services/jobs/src/index.ts';
import type { AiDeps } from '../../../../../packages/ai/src/index.ts';
import { appUrl, dataDir, encKey, env, isLocalMode, required, schemaSql } from './env.ts';
import { log } from './log.ts';

export interface PgliteDb {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
  exec(sql: string): Promise<unknown>;
  transaction<T>(fn: (tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface LocalRuntime {
  db: PgliteDb;
  memEvents: MemoryEvents;
  index: Map<string, IndexedStatus>;
  ingest(req: Request): Promise<Response>;
  runJob(job: IssueSeenJob): Promise<void>;
}

export interface AppDeps {
  mode: 'local' | 'production';
  state: StateStore;
  events: EventQuery;
  blobs: BlobStore;
  encKey: string;
  local: LocalRuntime | null;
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
  const state = new PgStateStore(await neonSql(required('DATABASE_URL')));
  const events = new TinybirdEvents({
    baseUrl: process.env.TINYBIRD_URL ?? 'https://api.tinybird.co',
    workspaceId: required('TINYBIRD_WORKSPACE_ID'),
    adminToken: required('TINYBIRD_ADMIN_TOKEN')
  });
  const blobs = new R2S3Blobs({
    accountId: required('R2_ACCOUNT_ID'),
    bucket: required('R2_BUCKET'),
    accessKeyId: required('R2_ACCESS_KEY_ID'),
    secretAccessKey: required('R2_SECRET_ACCESS_KEY')
  });
  return { mode: 'production', state, events, blobs, encKey: encKey(), local: null };
}

async function createLocal(): Promise<AppDeps> {
  if (process.env.NODE_ENV === 'production' && process.env.VERCEL) throw new Error('local mode refuses to run on Vercel; set DATABASE_URL');
  const { createLocalStores } = await import('../../../../../packages/stores/src/local.ts');
  const { db, state, events, blobs } = await createLocalStores(dataDir(), schemaSql());
  const key = encKey();
  const index = new Map<string, IndexedStatus>();

  const jobDeps = {
    state, encKey: key, dashboardUrl: appUrl(), log, hmacSecret: env.webhookHmacSecret, resendApiKey: env.resendApiKey || undefined, emailFrom: env.emailFrom,
    index: { set: async (projectId: string, fp: string, s: IndexedStatus) => { index.set(`${projectId}:${fp}`, s); } },
    // Triage runs in the background so ingest stays fast; failures are logged only.
    onTriage: async (issue: Issue) => {
      void runTriage(issue.orgId, issue.id).catch((e) => log('triage failed', { issue: issue.id, error: String(e) }));
    }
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

  const local: LocalRuntime = { db: db as unknown as PgliteDb, memEvents: events, index, ingest: (req) => handle(req, ingestDeps), runJob };
  log('local mode', { dataDir: dataDir() });
  return { mode: 'local', state, events, blobs, encKey: key, local };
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
  if (d.local) { d.local.index.set(`${issue.projectId}:${issue.fingerprint}`, status); return; }
  await internalPost('/internal/issue-status', { projectId: issue.projectId, fingerprint: issue.fingerprint, status });
}

// Drops a key from the ingest Worker's KV cache after it changes (deactivate, allowlists).
export async function invalidateKey(publicKey: string): Promise<void> {
  const d = await getDeps();
  if (d.local) return; // local ingest reads Postgres directly, nothing cached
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
