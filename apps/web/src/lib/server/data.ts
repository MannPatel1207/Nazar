// Read models for pages and API routes. Issue state comes from Postgres (StateStore); counts and
// last-seen come from the event store (Tinybird / MemoryEvents). Postgres last_seen only moves when
// an issue job runs, so display values always merge both.

import type {
  BreakdownDimension, BreakdownRow, HistogramBucket, Issue, IssueListQuery, IssueStatus, Level, Project, ReleaseHealthRow, StoredEvent
} from '../../../../../packages/stores/src/index.ts';
import { compareVersions } from '../../../../../packages/stores/src/index.ts';
import { symbolicateFrames } from '../../../../../packages/symbolicate/src/index.ts';
import type { RawFrame, SymFrame } from '../../../../../packages/symbolicate/src/index.ts';
import { getDeps, publishIssueStatus } from './deps.ts';
import { HttpError, type OrgContext } from './context.ts';
import { isMember, listMembers } from './members.ts';
import { log } from './log.ts';

const MIN = 60_000;
export const RANGES = { '24h': 24 * 60, '7d': 7 * 1440, '14d': 14 * 1440, '30d': 30 * 1440 } as const;
export type RangeKey = keyof typeof RANGES;
export const parseRange = (v: unknown): RangeKey => (typeof v === 'string' && v in RANGES ? (v as RangeKey) : '24h');
const ago = (minutes: number, now = Date.now()) => new Date(now - minutes * MIN).toISOString();
const STATS_WINDOW = 30 * 1440; // free-tier default retention

const maxIso = (a: string, b: string | undefined) => (b && Date.parse(b) > Date.parse(a) ? b : a);

export interface IssueRow {
  issue: Issue;
  projectName: string;
  events: number;
  users: number;
  lastSeen: string;
  firstSeen: string;
  spark: number[] | null;
  isNew: boolean;
  regressed: boolean;
  assigneeName: string | null;
}

export type IssueTab = 'unresolved' | 'new' | 'regressed' | 'resolved' | 'ignored';
export const ISSUE_TABS: { key: IssueTab; label: string }[] = [
  { key: 'unresolved', label: 'Unresolved' }, { key: 'new', label: 'New' }, { key: 'regressed', label: 'Regressed' },
  { key: 'resolved', label: 'Resolved' }, { key: 'ignored', label: 'Ignored' }
];
const tabStatus = (t: IssueTab): IssueStatus => (t === 'resolved' ? 'resolved' : t === 'ignored' ? 'ignored' : 'unresolved');

export async function projectsById(orgId: string): Promise<Map<string, Project>> {
  const { state } = await getDeps();
  return new Map((await state.listProjects(orgId)).map((p) => [p.id, p]));
}

function bucketsFill(rows: HistogramBucket[], from: number, to: number, bucketMinutes: number) {
  const size = bucketMinutes * MIN;
  const start = Math.floor(from / size) * size;
  const map = new Map(rows.map((r) => [Math.floor(Date.parse(r.bucket) / size) * size, r]));
  const out: { t: number; crashes: number; errors: number; users: number }[] = [];
  for (let t = start; t <= to; t += size) {
    const r = map.get(t);
    out.push({ t, crashes: r?.crashes ?? 0, errors: r?.errors ?? 0, users: r?.users ?? 0 });
  }
  return out;
}

export interface IssueListInput {
  tab: IssueTab;
  projectId?: string;
  minLevel?: Level;
  release?: string;
  q?: string;
  before?: string;
  limit?: number;
  spark?: boolean;
  assignee?: string; // 'me' | userId | 'none'
}

export async function listIssueRows(ctx: OrgContext, input: IssueListInput): Promise<{ rows: IssueRow[]; nextBefore: string | null }> {
  const { state, events } = await getDeps();
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const jsFilter = input.tab === 'new' || input.tab === 'regressed' || Boolean(input.assignee);
  const q: IssueListQuery = {
    status: tabStatus(input.tab), projectId: input.projectId || undefined, minLevel: input.minLevel, release: input.release || undefined,
    q: input.q || undefined, before: input.before || undefined, limit: jsFilter ? 200 : limit + 1
  };
  let issues = await state.listIssues(ctx.orgId, q);
  const dayAgo = Date.now() - 1440 * MIN;
  if (input.tab === 'new') issues = issues.filter((i) => Date.parse(i.firstSeen) >= dayAgo);
  if (input.tab === 'regressed') issues = issues.filter((i) => i.regressedAt);
  if (input.assignee === 'none') issues = issues.filter((i) => !i.assigneeId);
  else if (input.assignee) { const who = input.assignee === 'me' ? ctx.userId : input.assignee; issues = issues.filter((i) => i.assigneeId === who); }
  const more = issues.length > limit;
  issues = issues.slice(0, limit);
  const rows = await decorate(ctx, issues, Boolean(input.spark));
  return { rows, nextBefore: more && issues.length ? issues[issues.length - 1].lastSeen : null };
}

async function decorate(ctx: OrgContext, issues: Issue[], spark: boolean): Promise<IssueRow[]> {
  if (issues.length === 0) return [];
  const { events } = await getDeps();
  const [projects, stats, members] = await Promise.all([
    projectsById(ctx.orgId),
    events.issueStats(ctx.orgId, { fingerprints: issues.map((i) => i.fingerprint), from: ago(STATS_WINDOW), limit: 500 }).catch((e) => { log('issueStats failed', { error: String(e) }); return []; }),
    issues.some((i) => i.assigneeId) ? listMembers(ctx.orgId) : Promise.resolve([])
  ]);
  const byFp = new Map(stats.map((s) => [s.fingerprint, s]));
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const now = Date.now();
  let sparks: (number[] | null)[] = issues.map(() => null);
  if (spark) {
    // One batched query for all visible issues.
    try {
      const all = await events.sparklines(ctx.orgId, { fingerprints: issues.map((i) => i.fingerprint), from: ago(1440, now), bucketMinutes: 60 });
      sparks = issues.map((i) => bucketsFill(all[i.fingerprint] ?? [], now - 1440 * MIN, now, 60).map((b) => b.crashes + b.errors));
    } catch (e) { log('sparklines failed', { error: String(e) }); }
  }
  return issues.map((issue, idx) => {
    const s = byFp.get(issue.fingerprint);
    return {
      issue,
      projectName: projects.get(issue.projectId)?.name ?? issue.projectId,
      events: s?.events ?? 0,
      users: s?.users ?? 0,
      lastSeen: maxIso(issue.lastSeen, s?.lastSeen),
      firstSeen: issue.firstSeen,
      spark: sparks[idx],
      isNew: now - Date.parse(issue.firstSeen) < 1440 * MIN,
      regressed: Boolean(issue.regressedAt) && issue.status === 'unresolved',
      assigneeName: issue.assigneeId ? names.get(issue.assigneeId) ?? 'Former member' : null
    };
  });
}

export async function tabCounts(ctx: OrgContext, f: { projectId?: string; minLevel?: Level; release?: string; q?: string }): Promise<Record<IssueTab, string>> {
  const { state } = await getDeps();
  const base = { projectId: f.projectId || undefined, minLevel: f.minLevel, release: f.release || undefined, q: f.q || undefined, limit: 200 };
  const [open, resolved, ignored] = await Promise.all([
    state.listIssues(ctx.orgId, { ...base, status: 'unresolved' }),
    state.listIssues(ctx.orgId, { ...base, status: 'resolved' }),
    state.listIssues(ctx.orgId, { ...base, status: 'ignored' })
  ]);
  const n = (a: unknown[]) => (a.length >= 200 ? '200+' : String(a.length));
  const dayAgo = Date.now() - 1440 * MIN;
  return {
    unresolved: n(open), new: n(open.filter((i) => Date.parse(i.firstSeen) >= dayAgo)), regressed: n(open.filter((i) => i.regressedAt)),
    resolved: n(resolved), ignored: n(ignored)
  };
}

// ---- Status changes ----

export type IssueAction = 'resolve' | 'resolve_next' | 'ignore' | 'unresolve';

// "Resolve in next release": regress only for events from a release after the latest one seen.
export function nextRelease(v: string): string | null {
  if (!v) return null;
  const m = /(\d+)(?!.*\d)/.exec(v);
  if (!m || m.index === undefined) return v + '.1';
  return v.slice(0, m.index) + String(Number(m[1]) + 1) + v.slice(m.index + m[1].length);
}

export async function applyIssueAction(ctx: OrgContext, id: string, action: IssueAction): Promise<Issue> {
  const { state } = await getDeps();
  const issue = await state.getIssue(ctx.orgId, id);
  if (!issue) throw new HttpError(404, 'not_found');
  const patch = action === 'resolve' ? { status: 'resolved' as const, resolvedInRelease: null }
    : action === 'resolve_next' ? { status: 'resolved' as const, resolvedInRelease: nextRelease(issue.lastRelease) }
    : action === 'ignore' ? { status: 'ignored' as const } : { status: 'unresolved' as const };
  const updated = await state.updateIssue(ctx.orgId, id, patch, ctx.userId);
  if (!updated) throw new HttpError(404, 'not_found');
  await publishIssueStatus(updated);
  return updated;
}

export async function assignIssue(ctx: OrgContext, id: string, assigneeId: string | null): Promise<Issue> {
  const { state } = await getDeps();
  if (assigneeId && !(await isMember(ctx.orgId, assigneeId))) throw new HttpError(400, 'assignee_not_member');
  const updated = await state.updateIssue(ctx.orgId, id, { assigneeId }, ctx.userId);
  if (!updated) throw new HttpError(404, 'not_found');
  return updated;
}

// ---- Issue detail ----

export interface Crumb { t: string; k: string; m: string }
export interface IssueDetail {
  row: IssueRow;
  latest: StoredEvent | null;
  frames: SymFrame[];
  symbolicated: boolean;
  missingDebugFiles: string[];
  rawStack: string;
  exceptionType: string;
  exceptionValue: string;
  crumbs: Crumb[];
  breakdowns: { dim: BreakdownDimension; label: string; rows: BreakdownRow[] }[];
  releaseKey: string;
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');

export async function getIssueDetail(ctx: OrgContext, id: string): Promise<IssueDetail> {
  const { state, events, blobs } = await getDeps();
  const issue = await state.getIssue(ctx.orgId, id);
  if (!issue) throw new HttpError(404, 'not_found');
  const [row] = await decorate(ctx, [issue], false);
  const [latestList, ...bds] = await Promise.all([
    events.issueEvents(ctx.orgId, { fingerprint: issue.fingerprint, limit: 1 }).catch(() => [] as StoredEvent[]),
    ...(['release', 'os', 'model', 'screen'] as BreakdownDimension[]).map((d) => events.breakdown(ctx.orgId, issue.fingerprint, d, ago(STATS_WINDOW)).catch(() => [] as BreakdownRow[]))
  ]);
  const latest = latestList[0] ?? null;
  const p = (latest?.payload ?? {}) as Record<string, unknown>;
  const ex = (p.exception ?? {}) as Record<string, unknown>;
  const rawFrames: RawFrame[] = Array.isArray(ex.frames)
    ? (ex.frames as Record<string, unknown>[]).slice(0, 200).map((f) => ({
        fn: str(f.fn, 512) || undefined, file: str(f.file, 1024) || undefined,
        line: typeof f.line === 'number' ? f.line : undefined, col: typeof f.col === 'number' ? f.col : undefined, inApp: f.inApp === true
      }))
    : [];
  const releaseKey = latest ? latest.bundle || latest.release : '';
  let frames: SymFrame[] = rawFrames.map((f) => ({ ...f, symbolicated: false }));
  let symbolicated = false;
  let missing: string[] = [];
  if (rawFrames.length && releaseKey) {
    try {
      const r = await symbolicateFrames({ state, blobs }, ctx.orgId, issue.projectId, releaseKey, rawFrames);
      frames = r.frames; symbolicated = r.symbolicated; missing = r.missing;
    } catch (e) {
      log('symbolication failed', { issue: issue.id, error: String(e) });
    }
  }
  const crumbs: Crumb[] = Array.isArray(p.breadcrumbs)
    ? (p.breadcrumbs as Record<string, unknown>[]).slice(-100).map((c) => ({ t: str(c.t, 40), k: str(c.k, 16), m: str(c.m, 1024) }))
    : [];
  const labels: Record<string, string> = { release: 'Release', os: 'OS', model: 'Device', screen: 'Screen' };
  return {
    row, latest, frames, symbolicated, missingDebugFiles: missing,
    rawStack: str(ex.stack, 65536), exceptionType: str(ex.type, 256), exceptionValue: str(ex.value, 8192),
    crumbs,
    breakdowns: (['release', 'os', 'model', 'screen'] as BreakdownDimension[]).map((dim, i) => ({ dim, label: labels[dim], rows: bds[i].filter((r) => r.value) })),
    releaseKey
  };
}

export async function getIssueEvents(ctx: OrgContext, id: string, offset: number, limit = 20): Promise<{ issue: Issue; events: StoredEvent[] }> {
  const { state, events } = await getDeps();
  const issue = await state.getIssue(ctx.orgId, id);
  if (!issue) throw new HttpError(404, 'not_found');
  const list = await events.issueEvents(ctx.orgId, { fingerprint: issue.fingerprint, limit, offset: Math.max(0, Math.min(offset, 10_000)) });
  return { issue, events: list.filter((e) => e.projectId === issue.projectId) };
}

// ---- Overview ----

export interface Overview {
  range: RangeKey;
  buckets: { t: number; crashes: number; errors: number }[];
  bucketMinutes: number;
  from: number;
  to: number;
  errors: number;
  errorsPrev: number;
  usersAffected: number;
  usersCrashed: number;
  openFatal: number;
  newIssues: number;
  top: IssueRow[];
  marker: { pos: number; label: string } | null;
  noticed: Issue | null;
  aiEnabled: boolean;
  monitors: { id: string; name: string; status: string; days: { day: string; ratio: number | null }[]; pct: number | null }[];
  hasProjects: boolean;
}

export async function getOverview(ctx: OrgContext, range: RangeKey): Promise<Overview> {
  const { state, events } = await getDeps();
  const minutes = RANGES[range];
  const now = Date.now();
  const from = now - minutes * MIN;
  const bucketMinutes = range === '24h' ? 60 : range === '7d' ? 360 : 1440;
  const safe = <T,>(p: Promise<T>, fallback: T) => p.catch((e) => { log('overview query failed', { error: String(e) }); return fallback; });
  const [hist, prevHist, health, health30, stats, openFatal, open, settings, monitors, uptime, projects] = await Promise.all([
    safe(events.histogram(ctx.orgId, { from: ago(minutes, now), bucketMinutes }), [] as HistogramBucket[]),
    safe(events.histogram(ctx.orgId, { from: ago(minutes * 2, now), to: ago(minutes, now), bucketMinutes: minutes }), [] as HistogramBucket[]),
    safe(events.releaseHealth(ctx.orgId, { from: ago(minutes, now) }), [] as ReleaseHealthRow[]),
    safe(events.releaseHealth(ctx.orgId, { from: ago(STATS_WINDOW, now) }), [] as ReleaseHealthRow[]),
    safe(events.issueStats(ctx.orgId, { from: ago(minutes, now), limit: 25 }), []),
    state.listIssues(ctx.orgId, { status: 'unresolved', minLevel: 'fatal', limit: 200 }),
    state.listIssues(ctx.orgId, { status: 'unresolved', limit: 100 }),
    state.getOrgSettings(ctx.orgId),
    state.listUptimeMonitors(ctx.orgId),
    safe(events.uptimeSummary(ctx.orgId, ago(30 * 1440, now)), []),
    state.listProjects(ctx.orgId)
  ]);
  const buckets = bucketsFill(hist, from, now, bucketMinutes);
  const errors = buckets.reduce((s, b) => s + b.crashes + b.errors, 0);
  const errorsPrev = prevHist.reduce((s, b) => s + b.crashes + b.errors, 0);
  // Distinct users across releases are not available from the event store; releases rarely
  // share users inside one window, so the per-release sum is a close upper bound.
  const usersAffected = health.reduce((s, r) => s + r.usersAffected, 0);
  const usersCrashed = health.reduce((s, r) => s + r.usersCrashed, 0);

  // Top issues by events in the window, unresolved first.
  const issues = stats.length ? await state.getIssuesByFingerprint(ctx.orgId, stats.map((s) => s.fingerprint)) : [];
  const byFp = new Map(issues.map((i) => [i.fingerprint, i]));
  const topIssues = stats.map((s) => byFp.get(s.fingerprint)).filter((i): i is Issue => Boolean(i) && i!.status === 'unresolved').slice(0, 5);
  const decorated = await decorate(ctx, topIssues, false);
  const statByFp = new Map(stats.map((s) => [s.fingerprint, s]));
  for (const r of decorated) { const s = statByFp.get(r.issue.fingerprint); if (s) { r.events = s.events; r.users = s.users; } }

  // Newest release whose first event (over the last 30 days) falls inside the window: dashed marker.
  const fresh = health30.filter((r) => r.release && Date.parse(r.firstSeen) > from).sort((a, b) => Date.parse(b.firstSeen) - Date.parse(a.firstSeen))[0];
  const marker = fresh ? {
    pos: Math.min(0.97, Math.max(0, (Date.parse(fresh.firstSeen) - from) / (now - from))),
    label: `v${fresh.release}${fresh.bundle ? ` · bundle ${fresh.bundle}` : ''} first seen`
  } : null;

  const days: string[] = [];
  for (let i = 29; i >= 0; i--) days.push(new Date(now - i * 1440 * MIN).toISOString().slice(0, 10));
  const mons = monitors.map((m) => {
    const rows = uptime.filter((u) => u.monitorId === m.id);
    const byDay = new Map(rows.map((r) => [r.day.slice(0, 10), r]));
    const ok = rows.reduce((s, r) => s + r.okChecks, 0);
    const n = rows.reduce((s, r) => s + r.checks, 0);
    return { id: m.id, name: m.name, status: m.lastStatus, pct: n ? ok / n : null, days: days.map((d) => { const r = byDay.get(d); return { day: d, ratio: r && r.checks ? r.okChecks / r.checks : null }; }) };
  });

  return {
    range, buckets, bucketMinutes, from, to: now, errors, errorsPrev, usersAffected, usersCrashed,
    openFatal: openFatal.length, newIssues: open.filter((i) => Date.parse(i.firstSeen) >= from).length,
    top: decorated, marker, noticed: open.find((i) => i.aiSummary) ?? null, aiEnabled: settings.aiEnabled, monitors: mons,
    hasProjects: projects.length > 0
  };
}

// ---- Releases ----

export interface ReleaseView extends ReleaseHealthRow { adoption: number; crashFree: number | null; type: 'OTA' | 'Store' }

export async function getReleases(ctx: OrgContext, projectId?: string): Promise<ReleaseView[]> {
  const { events } = await getDeps();
  const rows = await events.releaseHealth(ctx.orgId, { projectId: projectId || undefined, from: ago(STATS_WINDOW) });
  const total = rows.reduce((s, r) => s + r.usersAffected, 0) || 1;
  return rows
    .map((r) => ({ ...r, adoption: r.usersAffected / total, crashFree: r.usersAffected ? 1 - r.usersCrashed / r.usersAffected : null, type: (r.bundle ? 'OTA' : 'Store') as 'OTA' | 'Store' }))
    .sort((a, b) => compareVersions(b.release, a.release) || Date.parse(b.lastSeen) - Date.parse(a.lastSeen));
}
