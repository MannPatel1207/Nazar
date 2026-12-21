// Event storage. TinybirdEvents is production (free plan); MemoryEvents runs the same queries in
// JavaScript for tests and local mode, optionally persisted to a JSONL file by the caller.

import type {
  BreakdownDimension, BreakdownRow, EventAppender, EventQuery, EventRow, HistogramBucket, IssueStat,
  ReleaseHealthRow, StoredEvent, UptimeDay
} from './types.ts';

type UptimeRow = { org_id: string; monitor_id: string; ts: string; ok: number; status: number; ms: number };

const parsePayload = (p: string): Record<string, unknown> => { try { return JSON.parse(p); } catch { return {}; } };
const toStored = (r: EventRow): StoredEvent => ({
  eventId: r.event_id, fingerprint: r.fingerprint, projectId: r.project_id, ts: r.ts, level: r.level, platform: r.platform,
  release: r.release, bundle: r.bundle, userId: r.user_id, screen: r.screen, payload: parsePayload(r.payload)
});

export class MemoryEvents implements EventQuery, EventAppender {
  rows: EventRow[] = [];
  uptime: UptimeRow[] = [];
  private onAppend?: (rows: EventRow[]) => void;
  constructor(opts: { rows?: EventRow[]; onAppend?: (rows: EventRow[]) => void } = {}) {
    this.rows = opts.rows ?? [];
    this.onAppend = opts.onAppend;
  }

  async append(rows: EventRow[]) { this.rows.push(...rows); this.onAppend?.(rows); }
  async appendUptime(rows: UptimeRow[]) { this.uptime.push(...rows); }

  private scope(orgId: string, from?: string, to?: string) {
    const f = from ? Date.parse(from) : -Infinity;
    const t = to ? Date.parse(to) : Infinity;
    return this.rows.filter((r) => r.org_id === orgId && Date.parse(r.ts) >= f && Date.parse(r.ts) < t);
  }

  async issueStats(orgId: string, q: { projectId?: string; fingerprints?: string[]; from: string; to?: string; limit?: number }): Promise<IssueStat[]> {
    const map = new Map<string, { events: number; users: Set<string>; first: string; last: string }>();
    for (const r of this.scope(orgId, q.from, q.to)) {
      if (q.projectId && r.project_id !== q.projectId) continue;
      if (q.fingerprints && !q.fingerprints.includes(r.fingerprint)) continue;
      const s = map.get(r.fingerprint) ?? { events: 0, users: new Set(), first: r.ts, last: r.ts };
      s.events += r.count;
      s.users.add(r.user_id);
      if (r.ts < s.first) s.first = r.ts;
      if (r.ts > s.last) s.last = r.ts;
      map.set(r.fingerprint, s);
    }
    return [...map].map(([fingerprint, s]) => ({ fingerprint, events: s.events, users: s.users.size, firstSeen: s.first, lastSeen: s.last }))
      .sort((a, b) => b.events - a.events).slice(0, q.limit ?? 500);
  }

  async issueEvents(orgId: string, q: { projectId?: string; fingerprint?: string; eventId?: string; userId?: string; limit?: number; offset?: number }) {
    return this.scope(orgId)
      .filter((r) => (!q.projectId || r.project_id === q.projectId) && (!q.fingerprint || r.fingerprint === q.fingerprint) && (!q.eventId || r.event_id === q.eventId) && (!q.userId || r.user_id === q.userId))
      .sort((a, b) => (a.ts < b.ts ? 1 : -1))
      .slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 20))
      .map(toStored);
  }

  async histogram(orgId: string, q: { projectId?: string; fingerprint?: string; from: string; to?: string; bucketMinutes: number }): Promise<HistogramBucket[]> {
    const size = q.bucketMinutes * 60_000;
    const map = new Map<number, { crashes: number; errors: number; users: Set<string> }>();
    for (const r of this.scope(orgId, q.from, q.to)) {
      if (q.projectId && r.project_id !== q.projectId) continue;
      if (q.fingerprint && r.fingerprint !== q.fingerprint) continue;
      const b = Math.floor(Date.parse(r.ts) / size) * size;
      const s = map.get(b) ?? { crashes: 0, errors: 0, users: new Set() };
      if (r.level === 'fatal') s.crashes += r.count; else s.errors += r.count;
      s.users.add(r.user_id);
      map.set(b, s);
    }
    return [...map].sort((a, b) => a[0] - b[0]).map(([b, s]) => ({ bucket: new Date(b).toISOString(), crashes: s.crashes, errors: s.errors, users: s.users.size }));
  }

  async sparklines(orgId: string, q: { fingerprints: string[]; from: string; to?: string; bucketMinutes: number }): Promise<Record<string, HistogramBucket[]>> {
    const want = new Set(q.fingerprints);
    const size = q.bucketMinutes * 60_000;
    const map = new Map<string, Map<number, { crashes: number; errors: number; users: Set<string> }>>();
    for (const r of this.scope(orgId, q.from, q.to)) {
      if (!want.has(r.fingerprint)) continue;
      const per = map.get(r.fingerprint) ?? new Map();
      const b = Math.floor(Date.parse(r.ts) / size) * size;
      const s = per.get(b) ?? { crashes: 0, errors: 0, users: new Set<string>() };
      if (r.level === 'fatal') s.crashes += r.count; else s.errors += r.count;
      s.users.add(r.user_id);
      per.set(b, s);
      map.set(r.fingerprint, per);
    }
    const out: Record<string, HistogramBucket[]> = {};
    for (const [fp, per] of map) {
      out[fp] = [...per].sort((a, b) => a[0] - b[0]).map(([b, s]) => ({ bucket: new Date(b).toISOString(), crashes: s.crashes, errors: s.errors, users: s.users.size }));
    }
    return out;
  }

  async breakdown(orgId: string, fingerprint: string, dimension: BreakdownDimension, from: string, projectId?: string): Promise<BreakdownRow[]> {
    const map = new Map<string, number>();
    for (const r of this.scope(orgId, from)) {
      if (r.fingerprint !== fingerprint || (projectId && r.project_id !== projectId)) continue;
      const p = parsePayload(r.payload) as { device?: { os?: string; model?: string } };
      const v = dimension === 'release' ? (r.bundle ? `${r.release} (${r.bundle})` : r.release)
        : dimension === 'platform' ? r.platform : dimension === 'screen' ? r.screen
        : dimension === 'os' ? p.device?.os ?? '' : p.device?.model ?? '';
      map.set(v, (map.get(v) ?? 0) + r.count);
    }
    return [...map].map(([value, events]) => ({ value, events })).sort((a, b) => b.events - a.events).slice(0, 10);
  }

  async releaseHealth(orgId: string, q: { projectId?: string; from: string }): Promise<ReleaseHealthRow[]> {
    const map = new Map<string, { release: string; bundle: string; first: string; last: string; events: number; users: Set<string>; crashed: Set<string>; fps: Set<string> }>();
    for (const r of this.scope(orgId, q.from)) {
      if (q.projectId && r.project_id !== q.projectId) continue;
      const k = r.release + '\u0000' + r.bundle;
      const s = map.get(k) ?? { release: r.release, bundle: r.bundle, first: r.ts, last: r.ts, events: 0, users: new Set(), crashed: new Set(), fps: new Set() };
      s.events += r.count;
      s.users.add(r.user_id);
      if (r.level === 'fatal') s.crashed.add(r.user_id);
      s.fps.add(r.fingerprint);
      if (r.ts < s.first) s.first = r.ts;
      if (r.ts > s.last) s.last = r.ts;
      map.set(k, s);
    }
    return [...map.values()].sort((a, b) => (a.last < b.last ? 1 : -1)).slice(0, 50).map((s) => ({
      release: s.release, bundle: s.bundle, firstSeen: s.first, lastSeen: s.last, events: s.events,
      usersAffected: s.users.size, usersCrashed: s.crashed.size, issues: s.fps.size
    }));
  }

  async uptimeSummary(orgId: string, from: string): Promise<UptimeDay[]> {
    const map = new Map<string, { ok: number; n: number; ms: number }>();
    for (const r of this.uptime) {
      if (r.org_id !== orgId || r.ts < from) continue;
      const k = r.monitor_id + '|' + r.ts.slice(0, 10);
      const s = map.get(k) ?? { ok: 0, n: 0, ms: 0 };
      s.ok += r.ok; s.n += 1; s.ms += r.ms;
      map.set(k, s);
    }
    return [...map].map(([k, s]) => { const [monitorId, day] = k.split('|'); return { monitorId, day, okChecks: s.ok, checks: s.n, avgMs: s.ms / s.n }; });
  }
}

// ---- Tinybird ----

function b64url(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Tinybird JWTs are HS256-signed with the workspace admin token. fixed_params pins org_id
// server-side: whatever the caller passes, Tinybird uses the org in the token.
export async function signTinybirdJwt(adminToken: string, workspaceId: string, orgId: string, pipes: string[], ttlSeconds = 300): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    workspace_id: workspaceId,
    name: `org_${orgId}`.slice(0, 64),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    scopes: pipes.map((resource) => ({ type: 'PIPES:READ', resource, fixed_params: { org_id: orgId } }))
  }));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(adminToken), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${payload}`)));
  return `${header}.${payload}.${b64url(sig)}`;
}

const PIPES = ['issue_stats', 'issue_events', 'event_histogram', 'issue_sparklines', 'issue_breakdown', 'release_health', 'uptime_summary'];
const tbTime = (iso: string) => iso.replace('T', ' ').replace('Z', '').slice(0, 23);

export interface TinybirdConfig {
  baseUrl: string;          // e.g. https://api.tinybird.co
  workspaceId: string;
  adminToken?: string;      // query side only (signs per-org JWTs); never in the ingest Worker
  appendToken?: string;     // append-only (DATASOURCES:APPEND)
  fetch?: typeof fetch;
}

export class TinybirdEvents implements EventQuery, EventAppender {
  private cfg: TinybirdConfig;
  private jwts = new Map<string, { token: string; exp: number }>();
  constructor(cfg: TinybirdConfig) { this.cfg = cfg; }
  private get f() { return this.cfg.fetch ?? fetch; }

  private async jwt(orgId: string): Promise<string> {
    const hit = this.jwts.get(orgId);
    if (hit && hit.exp > Date.now() + 30_000) return hit.token;
    if (!this.cfg.adminToken) throw new Error('Tinybird admin token not configured');
    const token = await signTinybirdJwt(this.cfg.adminToken, this.cfg.workspaceId, orgId, PIPES);
    this.jwts.set(orgId, { token, exp: Date.now() + 300_000 });
    return token;
  }

  private async pipe<T>(orgId: string, name: string, params: Record<string, string | number | undefined>): Promise<T[]> {
    const qs = new URLSearchParams();
    qs.set('org_id', orgId);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
    const res = await this.f(`${this.cfg.baseUrl}/v0/pipes/${name}.json?${qs}`, { headers: { authorization: `Bearer ${await this.jwt(orgId)}` } });
    if (!res.ok) throw new Error(`tinybird ${name} ${res.status}`);
    return ((await res.json()) as { data: T[] }).data;
  }

  private async appendTo(ds: string, rows: object[]) {
    if (rows.length === 0) return;
    if (!this.cfg.appendToken) throw new Error('Tinybird append token not configured');
    const res = await this.f(`${this.cfg.baseUrl}/v0/events?name=${encodeURIComponent(ds)}`, {
      method: 'POST', headers: { authorization: `Bearer ${this.cfg.appendToken}` }, body: rows.map((r) => JSON.stringify(r)).join('\n')
    });
    if (!res.ok) throw new Error(`tinybird append ${res.status}`);
  }
  append(rows: EventRow[]) { return this.appendTo('events_v1', rows); }
  appendUptime(rows: UptimeRow[]) { return this.appendTo('uptime_checks_v1', rows); }

  async issueStats(orgId: string, q: { projectId?: string; fingerprints?: string[]; from: string; to?: string; limit?: number }) {
    const rows = await this.pipe<{ fingerprint: string; events: number; users: number; first_seen: string; last_seen: string }>(orgId, 'issue_stats', {
      project_id: q.projectId, fingerprints: q.fingerprints?.join(','), from_ts: tbTime(q.from), to_ts: q.to ? tbTime(q.to) : undefined, limit: q.limit
    });
    return rows.map((r) => ({ fingerprint: r.fingerprint, events: Number(r.events), users: Number(r.users), firstSeen: r.first_seen, lastSeen: r.last_seen }));
  }

  async issueEvents(orgId: string, q: { projectId?: string; fingerprint?: string; eventId?: string; userId?: string; limit?: number; offset?: number }) {
    const rows = await this.pipe<Record<string, string>>(orgId, 'issue_events', { project_id: q.projectId, fingerprint: q.fingerprint, event_id: q.eventId, user_id: q.userId, limit: q.limit, offset: q.offset });
    return rows.map((r) => ({
      eventId: r.event_id, fingerprint: r.fingerprint, projectId: r.project_id, ts: r.ts, level: r.level, platform: r.platform,
      release: r.release, bundle: r.bundle, userId: r.user_id, screen: r.screen, payload: parsePayload(r.payload)
    }));
  }

  async histogram(orgId: string, q: { projectId?: string; fingerprint?: string; from: string; to?: string; bucketMinutes: number }) {
    const rows = await this.pipe<{ bucket: string; crashes: number; errors: number; users: number }>(orgId, 'event_histogram', {
      project_id: q.projectId, fingerprint: q.fingerprint, from_ts: tbTime(q.from), to_ts: q.to ? tbTime(q.to) : undefined, bucket_minutes: q.bucketMinutes
    });
    return rows.map((r) => ({ bucket: r.bucket, crashes: Number(r.crashes), errors: Number(r.errors), users: Number(r.users) }));
  }

  async sparklines(orgId: string, q: { fingerprints: string[]; from: string; to?: string; bucketMinutes: number }) {
    const out: Record<string, HistogramBucket[]> = {};
    if (q.fingerprints.length === 0) return out;
    const rows = await this.pipe<{ fingerprint: string; bucket: string; crashes: number; errors: number; users: number }>(orgId, 'issue_sparklines', {
      fingerprints: q.fingerprints.slice(0, 200).join(','), from_ts: tbTime(q.from), to_ts: q.to ? tbTime(q.to) : undefined, bucket_minutes: q.bucketMinutes
    });
    for (const r of rows) (out[r.fingerprint] ??= []).push({ bucket: r.bucket, crashes: Number(r.crashes), errors: Number(r.errors), users: Number(r.users) });
    return out;
  }

  async breakdown(orgId: string, fingerprint: string, dimension: BreakdownDimension, from: string, projectId?: string) {
    const rows = await this.pipe<{ value: string; events: number }>(orgId, 'issue_breakdown', { project_id: projectId, fingerprint, dimension, from_ts: tbTime(from) });
    return rows.map((r) => ({ value: r.value, events: Number(r.events) }));
  }

  async releaseHealth(orgId: string, q: { projectId?: string; from: string }) {
    const rows = await this.pipe<Record<string, string | number>>(orgId, 'release_health', { project_id: q.projectId, from_ts: tbTime(q.from) });
    return rows.map((r) => ({
      release: String(r.release), bundle: String(r.bundle), firstSeen: String(r.first_seen), lastSeen: String(r.last_seen), events: Number(r.events),
      usersAffected: Number(r.users_affected), usersCrashed: Number(r.users_crashed), issues: Number(r.issues)
    }));
  }

  async uptimeSummary(orgId: string, from: string) {
    const rows = await this.pipe<Record<string, string | number>>(orgId, 'uptime_summary', { from_ts: tbTime(from) });
    return rows.map((r) => ({ monitorId: String(r.monitor_id), day: String(r.day), okChecks: Number(r.ok_checks), checks: Number(r.checks), avgMs: Number(r.avg_ms) }));
  }
}
