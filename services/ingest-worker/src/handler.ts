// Ingest handler. Free-tier budget (ADR 0002): key check, size limits, validation, scrubbing,
// stage-1 fingerprint, append. No symbolication, no Postgres on this path.

import { validateEnvelope, scrubItem, fingerprint } from '../../../packages/shared/src/index.ts';
import type { Item } from '../../../packages/shared/src/index.ts';

export const LIMITS = {
  gzipBytes: 64 * 1024,
  rawBytes: 256 * 1024,
  decompressedBytes: 1024 * 1024
};

export interface KeyRecord {
  orgId: string;
  projectId: string;
  active: boolean;
  allowedOrigins: string[];   // empty = any origin
  allowedBundleIds: string[]; // empty = any app
  retentionDays: number;
}
export interface KeyStore { get(publicKey: string): Promise<KeyRecord | null> }

export interface EventRow {
  org_id: string;
  project_id: string;
  event_id: string;
  fingerprint: string;
  fp_method: string;
  type: string;
  level: string;
  ts: string;
  received_at: string;
  platform: string;
  environment: string;
  release: string;
  bundle: string;
  exception_type: string;
  message: string;
  user_id: string;
  screen: string;
  count: number;
  retention_days: number;
  payload: string;
}
export interface EventStore { append(rows: EventRow[]): Promise<void> }

// Known issue fingerprints and their status (KV-backed in production; written by the issue job
// only when status changes). Ingest sends a job for unknown issues and for resolved ones (so
// regressions are caught), never for open or ignored ones. Reads only on this path.
export type IndexedStatus = 'open' | 'resolved' | 'ignored';
export interface IssueIndex { status(projectId: string, fp: string): Promise<IndexedStatus | null> }

export interface IssueSeenJob {
  type: 'issue.seen';
  orgId: string;
  projectId: string;
  fingerprint: string;
  eventId: string;
  release: string;   // app version (compared for "resolve in next release")
  bundle: string;    // OTA bundle id, '' for store builds
  title: string;
  culprit: string;
  level: 'fatal' | 'error' | 'warning' | 'info';
  platform: string;
  itemType: 'error' | 'message';
  ts: string;
}

// "onPlaceOrder in app:///index.android.bundle" from the innermost in-app frame, else the top
// stack line. Readable after symbolication; minified until then.
export function culpritOf(item: Item): string {
  const frames = item.exception?.frames ?? [];
  const f = frames.find((x) => x.inApp) ?? frames[0];
  if (f) return `${f.fn ?? '?'} in ${f.file ?? '?'}`.slice(0, 300);
  const line = item.exception?.stack?.split('\n').map((l) => l.trim()).find((l) => l.startsWith('at '));
  return (line ?? item.screen ?? '').slice(0, 300);
}
export interface JobQueue { enqueue(job: IssueSeenJob): Promise<void> }

export interface Deps {
  keys: KeyStore;
  events: EventStore;
  issues: IssueIndex;
  jobs: JobQueue;
  now: () => Date;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

const PATH = /^\/api\/([A-Za-z0-9_-]{1,64})\/events\/?$/;

class HttpError extends Error {
  status: number;
  extra: Record<string, string>;
  constructor(status: number, code: string, extra: Record<string, string> = {}) {
    super(code);
    this.status = status;
    this.extra = extra;
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }
  });
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin) return {};
  return { 'access-control-allow-origin': origin, vary: 'Origin' };
}

// Reads the body with hard byte limits, before and after decompression (gzip-bomb safe).
async function readBody(req: Request): Promise<Uint8Array> {
  const enc = (req.headers.get('content-encoding') ?? 'identity').toLowerCase();
  if (enc !== 'identity' && enc !== 'gzip') throw new HttpError(415, 'unsupported_encoding');
  const wireLimit = enc === 'gzip' ? LIMITS.gzipBytes : LIMITS.rawBytes;
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > wireLimit) throw new HttpError(413, 'too_large');
  if (!req.body) throw new HttpError(400, 'empty_body');

  let stream: ReadableStream<Uint8Array> = req.body;
  let wire = 0;
  stream = stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      wire += chunk.byteLength;
      if (wire > wireLimit) { ctl.error(new HttpError(413, 'too_large')); return; }
      ctl.enqueue(chunk);
    }
  }));
  if (enc === 'gzip') stream = stream.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);

  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > LIMITS.decompressedBytes) { await reader.cancel(); throw new HttpError(413, 'too_large'); }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'bad_encoding');
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

function toRow(key: KeyRecord, item: Item, fp: { hash: string; method: string }, receivedAt: string): EventRow {
  return {
    org_id: key.orgId,
    project_id: key.projectId,
    event_id: item.id.toLowerCase(),
    fingerprint: fp.hash,
    fp_method: fp.method,
    type: item.type,
    level: item.level,
    ts: item.ts,
    received_at: receivedAt,
    platform: item.platform ?? 'other',
    environment: item.environment ?? 'production',
    release: item.release?.version ?? '',
    bundle: item.release?.bundle ?? '',
    exception_type: item.exception?.type ?? '',
    message: (item.exception ? item.exception.value : item.message) ?? '',
    user_id: item.user?.id ?? '',
    screen: item.screen ?? '',
    count: item.count ?? 1,
    retention_days: key.retentionDays,
    payload: JSON.stringify(item)
  };
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const url = new URL(req.url);
  const origin = req.headers.get('origin');
  const m = PATH.exec(url.pathname);
  if (!m) return json(404, { error: 'not_found' });

  if (req.method === 'OPTIONS') {
    // Preflight carries no key; the real origin check happens on the POST.
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(origin),
        'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type, content-encoding, x-key, x-app-bundle',
        'access-control-max-age': '86400'
      }
    });
  }
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, { allow: 'POST, OPTIONS' });

  try {
    const ctype = req.headers.get('content-type') ?? '';
    if (!ctype.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'unsupported_media_type');

    const publicKey = req.headers.get('x-key');
    if (!publicKey || publicKey.length > 128) throw new HttpError(401, 'missing_key');
    const key = await deps.keys.get(publicKey);
    if (!key || !key.active) throw new HttpError(401, 'unknown_key');
    if (key.projectId !== m[1]) throw new HttpError(403, 'key_project_mismatch');
    if (origin && key.allowedOrigins.length > 0 && !key.allowedOrigins.includes(origin)) throw new HttpError(403, 'origin_not_allowed');
    const bundle = req.headers.get('x-app-bundle');
    if (key.allowedBundleIds.length > 0 && (!bundle || !key.allowedBundleIds.includes(bundle))) throw new HttpError(403, 'app_not_allowed');

    const bytes = await readBody(req);
    let body: unknown;
    try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new HttpError(400, 'invalid_json'); }

    const result = validateEnvelope(body);
    if (!result.ok) throw new HttpError(400, result.error);

    const receivedAt = deps.now().toISOString();
    const rows: EventRow[] = [];
    const firstByFp = new Map<string, Item>();
    for (const { item } of result.items) {
      const clean = scrubItem(item);
      const fp = await fingerprint(key.projectId, clean);
      rows.push(toRow(key, clean, fp, receivedAt));
      if (!firstByFp.has(fp.hash)) firstByFp.set(fp.hash, clean);
    }

    if (rows.length > 0) {
      try { await deps.events.append(rows); }
      catch (e) {
        deps.log?.('event store append failed', { error: String(e) });
        throw new HttpError(503, 'store_unavailable', { 'retry-after': '30' });
      }
    }

    // New fingerprints become an issue job. Events are already stored, so a failed enqueue
    // is logged and picked up later by the reconciliation sweep instead of failing the request.
    for (const [fp, item] of firstByFp) {
      try {
        const known = await deps.issues.status(key.projectId, fp);
        if (known === 'open' || known === 'ignored') continue;
        const title = item.exception ? `${item.exception.type}: ${item.exception.value ?? ''}` : (item.message ?? '');
        await deps.jobs.enqueue({
          type: 'issue.seen', orgId: key.orgId, projectId: key.projectId, fingerprint: fp, eventId: item.id,
          release: item.release?.version ?? '', bundle: item.release?.bundle ?? '', title: title.slice(0, 256),
          culprit: culpritOf(item), level: item.level, platform: item.platform ?? 'other', itemType: item.type, ts: item.ts
        });
      } catch (e) {
        deps.log?.('issue job enqueue failed', { error: String(e), fp });
      }
    }

    return json(202, { accepted: rows.length, dropped: result.dropped }, corsHeaders(origin));
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message }, { ...corsHeaders(origin), ...e.extra });
    deps.log?.('unhandled ingest error', { error: String(e) });
    return json(500, { error: 'internal' }, corsHeaders(origin));
  }
}
