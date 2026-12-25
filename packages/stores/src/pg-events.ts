// Event storage in Postgres, for the "Vercel + Neon" launch mode (ADR 0006): the same queries as
// TinybirdEvents, so the dashboard, AI and MCP server work unchanged. Fine for the free tier's
// volume; move to Tinybird (set TINYBIRD_* env vars) when Neon storage or query time gets tight.
// Every query runs with app.org_id set, so row-level security applies to events and uptime_checks.

import type { Row, Sql } from './pg-state.ts';
import type {
  BlobStore, BreakdownDimension, BreakdownRow, EventAppender, EventQuery, EventRow, HistogramBucket, IssueStat,
  ReleaseHealthRow, StoredEvent, UptimeDay
} from './types.ts';

type UptimeRow = { org_id: string; monitor_id: string; ts: string; ok: number; status: number; ms: number };

// Drivers return Date objects or Postgres text ("2026-12-20 10:00:00+00"); normalise both to ISO.
const iso = (v: unknown): string => {
  if (v instanceof Date) return v.toISOString();
  const s = String(v).replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  return new Date(s).toISOString();
};
const num = (v: unknown): number => Number(v ?? 0);
const EVENT_COLS = ['org_id', 'project_id', 'event_id', 'fingerprint', 'fp_method', 'type', 'level', 'ts', 'received_at', 'platform',
  'environment', 'release', 'bundle', 'exception_type', 'message', 'user_id', 'screen', 'count', 'retention_days', 'payload'] as const;
const CHUNK = 200; // rows per insert statement (20 params each, well under Postgres' 65k limit)

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = key(r); (m.get(k) ?? m.set(k, []).get(k)!).push(r); }
  return m;
}

function parsePayload(p: unknown): Record<string, unknown> {
  if (p && typeof p === 'object') return p as Record<string, unknown>;
  try { return JSON.parse(String(p)); } catch { return {}; }
}

function toStored(r: Row): StoredEvent {
  return {
    eventId: String(r.event_id), fingerprint: String(r.fingerprint), projectId: String(r.project_id), ts: iso(r.ts), level: String(r.level),
    platform: String(r.platform), release: String(r.release), bundle: String(r.bundle), userId: String(r.user_id), screen: String(r.screen),
    payload: parsePayload(r.payload)
  };
}

// Builds "where" clauses with numbered params. `?` marks where the value goes.
class Where {
  params: unknown[];
  parts: string[] = [];
  constructor(orgId: string) { this.params = [orgId]; this.parts.push('org_id = $1'); }
  add(sql: string, v: unknown) { this.params.push(v); this.parts.push(sql.replaceAll('?', '$' + this.params.length)); return this; }
  p(v: unknown): string { this.params.push(v); return '$' + this.params.length; }
  get sql() { return this.parts.join(' and '); }
}

const bucketExpr = (p: string) => `to_timestamp(floor(extract(epoch from ts) / (${p}::int * 60)) * (${p}::int * 60))`;

export class PgEvents implements EventQuery, EventAppender {
  private sql: Sql;
  constructor(sql: Sql) { this.sql = sql; }

  private q(orgId: string, text: string, params: unknown[]): Promise<Row[]> {
    return this.sql.run(orgId, [{ text, params }]).then((r) => r[0]);
  }

  async append(rows: EventRow[]): Promise<void> {
    for (const [orgId, orgRows] of groupBy(rows, (r) => r.org_id)) {
      const stmts = [];
      for (let i = 0; i < orgRows.length; i += CHUNK) {
        const part = orgRows.slice(i, i + CHUNK);
        const params: unknown[] = [];
        const values = part.map((r) => '(' + EVENT_COLS.map((c) => {
          const v = c === 'payload' ? (typeof r.payload === 'string' && r.payload ? r.payload : '{}') : r[c];
          params.push(v);
          const n = '$' + params.length;
          return c === 'payload' ? n + '::jsonb' : c === 'ts' || c === 'received_at' ? n + '::timestamptz' : n;
        }).join(', ') + ')');
        stmts.push({ text: `insert into events (${EVENT_COLS.join(', ')}) values ${values.join(', ')}`, params });
      }
      await this.sql.run(orgId, stmts);
    }
  }

  async appendUptime(rows: UptimeRow[]): Promise<void> {
    for (const [orgId, orgRows] of groupBy(rows, (r) => r.org_id)) {
      const params: unknown[] = [];
      const values = orgRows.map((r) => {
        params.push(r.org_id, r.monitor_id, r.ts, r.ok, r.status, r.ms);
        const b = params.length - 5;
        return `($${b}, $${b + 1}, $${b + 2}::timestamptz, $${b + 3}, $${b + 4}, $${b + 5})`;
      });
      await this.sql.run(orgId, [{ text: `insert into uptime_checks (org_id, monitor_id, ts, ok, status, ms) values ${values.join(', ')}`, params }]);
    }
  }

  async issueStats(orgId: string, q: { projectId?: string; fingerprints?: string[]; from: string; to?: string; limit?: number }): Promise<IssueStat[]> {
    const w = new Where(orgId).add('ts >= ?::timestamptz', q.from);
    if (q.to) w.add('ts < ?::timestamptz', q.to);
    if (q.projectId) w.add('project_id = ?', q.projectId);
    if (q.fingerprints) w.add('fingerprint = any(?::text[])', q.fingerprints);
    const limit = w.p(Math.min(Math.max(q.limit ?? 500, 1), 1000));
    const rows = await this.q(orgId, `select fingerprint, sum(count) as events, count(distinct user_id) as users, min(ts) as first_seen, max(ts) as last_seen
      from events where ${w.sql} group by fingerprint order by events desc limit ${limit}`, w.params);
    return rows.map((r) => ({ fingerprint: String(r.fingerprint), events: num(r.events), users: num(r.users), firstSeen: iso(r.first_seen), lastSeen: iso(r.last_seen) }));
  }

  async issueEvents(orgId: string, q: { projectId?: string; fingerprint?: string; eventId?: string; userId?: string; limit?: number; offset?: number }): Promise<StoredEvent[]> {
    const w = new Where(orgId);
    if (q.projectId) w.add('project_id = ?', q.projectId);
    if (q.fingerprint) w.add('fingerprint = ?', q.fingerprint);
    if (q.eventId) w.add('event_id = ?', q.eventId);
    if (q.userId) w.add('user_id = ?', q.userId);
    const limit = w.p(Math.min(Math.max(q.limit ?? 20, 1), 100));
    const offset = w.p(Math.max(q.offset ?? 0, 0));
    const rows = await this.q(orgId, `select * from events where ${w.sql} order by ts desc limit ${limit} offset ${offset}`, w.params);
    return rows.map(toStored);
  }

  async histogram(orgId: string, q: { projectId?: string; fingerprint?: string; from: string; to?: string; bucketMinutes: number }): Promise<HistogramBucket[]> {
    const w = new Where(orgId).add('ts >= ?::timestamptz', q.from);
    if (q.to) w.add('ts < ?::timestamptz', q.to);
    if (q.projectId) w.add('project_id = ?', q.projectId);
    if (q.fingerprint) w.add('fingerprint = ?', q.fingerprint);
    const m = w.p(Math.max(1, Math.round(q.bucketMinutes)));
    const rows = await this.q(orgId, `select ${bucketExpr(m)} as bucket,
        coalesce(sum(count) filter (where level = 'fatal'), 0) as crashes,
        coalesce(sum(count) filter (where level <> 'fatal'), 0) as errors,
        count(distinct user_id) as users
      from events where ${w.sql} group by 1 order by 1`, w.params);
    return rows.map((r) => ({ bucket: iso(r.bucket), crashes: num(r.crashes), errors: num(r.errors), users: num(r.users) }));
  }

  async sparklines(orgId: string, q: { fingerprints: string[]; from: string; to?: string; bucketMinutes: number }): Promise<Record<string, HistogramBucket[]>> {
    const out: Record<string, HistogramBucket[]> = {};
    if (q.fingerprints.length === 0) return out;
    const w = new Where(orgId).add('ts >= ?::timestamptz', q.from).add('fingerprint = any(?::text[])', q.fingerprints.slice(0, 200));
    if (q.to) w.add('ts < ?::timestamptz', q.to);
    const m = w.p(Math.max(1, Math.round(q.bucketMinutes)));
    const rows = await this.q(orgId, `select fingerprint, ${bucketExpr(m)} as bucket,
        coalesce(sum(count) filter (where level = 'fatal'), 0) as crashes,
        coalesce(sum(count) filter (where level <> 'fatal'), 0) as errors,
        count(distinct user_id) as users
      from events where ${w.sql} group by 1, 2 order by 1, 2`, w.params);
    for (const r of rows) (out[String(r.fingerprint)] ??= []).push({ bucket: iso(r.bucket), crashes: num(r.crashes), errors: num(r.errors), users: num(r.users) });
    return out;
  }

  async breakdown(orgId: string, fingerprint: string, dimension: BreakdownDimension, from: string, projectId?: string): Promise<BreakdownRow[]> {
    const expr: Record<BreakdownDimension, string> = {
      release: `case when bundle <> '' then release || ' (' || bundle || ')' else release end`,
      platform: 'platform',
      screen: 'screen',
      os: `coalesce(payload -> 'device' ->> 'os', '')`,
      model: `coalesce(payload -> 'device' ->> 'model', '')`
    };
    if (!(dimension in expr)) throw new Error('bad dimension');
    const w = new Where(orgId).add('fingerprint = ?', fingerprint).add('ts >= ?::timestamptz', from);
    if (projectId) w.add('project_id = ?', projectId);
    const rows = await this.q(orgId, `select ${expr[dimension]} as value, sum(count) as events from events where ${w.sql}
      group by 1 order by 2 desc limit 10`, w.params);
    return rows.map((r) => ({ value: String(r.value ?? ''), events: num(r.events) }));
  }

  async releaseHealth(orgId: string, q: { projectId?: string; from: string }): Promise<ReleaseHealthRow[]> {
    const w = new Where(orgId).add('ts >= ?::timestamptz', q.from);
    if (q.projectId) w.add('project_id = ?', q.projectId);
    const rows = await this.q(orgId, `select release, bundle, min(ts) as first_seen, max(ts) as last_seen, sum(count) as events,
        count(distinct user_id) as users_affected, count(distinct user_id) filter (where level = 'fatal') as users_crashed,
        count(distinct fingerprint) as issues
      from events where ${w.sql} group by release, bundle order by last_seen desc limit 50`, w.params);
    return rows.map((r) => ({
      release: String(r.release), bundle: String(r.bundle), firstSeen: iso(r.first_seen), lastSeen: iso(r.last_seen), events: num(r.events),
      usersAffected: num(r.users_affected), usersCrashed: num(r.users_crashed), issues: num(r.issues)
    }));
  }

  async uptimeSummary(orgId: string, from: string): Promise<UptimeDay[]> {
    const rows = await this.q(orgId, `select monitor_id, to_char(ts at time zone 'UTC', 'YYYY-MM-DD') as day, sum(ok) as ok_checks, count(*) as checks, avg(ms) as avg_ms
      from uptime_checks where org_id = $1 and ts >= $2::timestamptz group by 1, 2 order by 2`, [orgId, from]);
    return rows.map((r) => ({ monitorId: String(r.monitor_id), day: String(r.day), okChecks: num(r.ok_checks), checks: num(r.checks), avgMs: num(r.avg_ms) }));
  }

  // Deletes events past each key's retention and uptime checks older than 90 days, for all orgs.
  async purgeExpired(): Promise<{ events: number; checks: number }> {
    const [rows] = await this.sql.run(null, [{ text: 'select * from purge_expired_events()' }]);
    return { events: num(rows[0]?.events_deleted), checks: num(rows[0]?.checks_deleted) };
  }
}

// Uploaded files in Postgres (bytea), when R2 is not configured. Source maps are capped at 20 MB
// upstream; Neon's free plan has 0.5 GB, so keep an eye on storage.
export class PgBlobs implements BlobStore {
  private sql: Sql;
  constructor(sql: Sql) { this.sql = sql; }

  async put(key: string, data: Uint8Array, contentType = 'application/octet-stream'): Promise<void> {
    await this.sql.run(null, [{
      text: `insert into blobs (key, content_type, data) values ($1, $2, decode($3, 'base64'))
             on conflict (key) do update set content_type = excluded.content_type, data = excluded.data, created_at = now()`,
      params: [key, contentType, toBase64(data)]
    }]);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const [rows] = await this.sql.run(null, [{ text: `select encode(data, 'base64') as b64 from blobs where key = $1`, params: [key] }]);
    return rows[0] ? fromBase64(String(rows[0].b64)) : null;
  }

  async delete(key: string): Promise<void> {
    await this.sql.run(null, [{ text: 'delete from blobs where key = $1', params: [key] }]);
  }
}

// Base64 keeps bytea transport identical over Neon's HTTP driver and PGlite.
function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(s: string): Uint8Array {
  const bin = atob(s.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
