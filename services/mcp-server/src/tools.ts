// Read-only MCP tools (ADR 0004). Every read goes through StateStore / EventQuery with the orgId of
// the authenticated token. No tool input names an org; ids from input are looked up inside that
// org only, so another org's issue or event id simply comes back "not found" (threat model T8).

import type { EventQuery, Issue, IssueStat, Scope, StateStore, StoredEvent } from '../../../packages/stores/src/index.ts';
import type { Schema } from './schema.ts';

export interface ToolContext { orgId: string; userId: string; state: StateStore; events: EventQuery; now: number }

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  anyScope: Scope[];               // the token needs at least one of these
  inputSchema: Schema;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, unknown>>;
}

// A failure the model can act on (not found, bad combination of arguments). Returned as a tool
// result with isError: true, as the spec asks for execution errors.
export class ToolError extends Error {
  readonly outcome: string;
  constructor(message: string, outcome = 'not_found') { super(message); this.outcome = outcome; }
}

export const READ_SCOPES: Scope[] = ['issues:read', 'releases:read', 'metrics:read'];
// Scope hierarchy: a write scope implies the matching read scope.
const IMPLIES: Partial<Record<Scope, Scope[]>> = { 'issues:write': ['issues:read'] };
export function effectiveScopes(scopes: Scope[]): Set<Scope> {
  const s = new Set<Scope>(scopes);
  for (const x of scopes) for (const y of IMPLIES[x] ?? []) s.add(y);
  return s;
}
export const allowed = (tool: ToolDef, scopes: Set<Scope>) => tool.anyScope.some((s) => scopes.has(s));

export const TOOL_ANNOTATIONS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const UUID = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
const PROJECT_ID: Schema = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$', description: 'Project id from list_projects (for example p_ab12cd34ef56).' };
const DAY = 86_400_000;
const STATS_DAYS = 14;
const since = (now: number, days: number) => new Date(now - days * DAY).toISOString();
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const int = (v: unknown, d: number) => (typeof v === 'number' ? v : d);

function issueSummary(i: Issue) {
  return {
    id: i.id, short_id: i.shortId, title: i.title, culprit: i.culprit, level: i.level, status: i.status, type: i.type,
    project_id: i.projectId, platform: i.platform, first_seen: i.firstSeen, last_seen: i.lastSeen,
    first_release: i.firstRelease, last_release: i.lastRelease, resolved_in_release: i.resolvedInRelease, regressed_at: i.regressedAt
  };
}
const statFields = (s: IssueStat | undefined) => ({ events_14d: s?.events ?? 0, users_14d: s?.users ?? 0, last_event_14d: s?.lastSeen ?? null });

type Payload = {
  exception?: { type?: string; value?: string; stack?: string; frames?: { fn?: string; file?: string; line?: number; col?: number; inApp?: boolean }[] };
  message?: string; environment?: string; device?: Record<string, unknown>; tags?: Record<string, string>;
  breadcrumbs?: { t: string; k: string; m: string }[]; release?: Record<string, unknown>; handled?: boolean; type?: string;
};

function eventSummary(e: StoredEvent) {
  const p = e.payload as Payload;
  const frames = p.exception?.frames ?? [];
  const inApp = frames.filter((f) => f.inApp);
  return {
    event_id: e.eventId, ts: e.ts, level: e.level, platform: e.platform, release: e.release, bundle: e.bundle, screen: e.screen,
    environment: p.environment ?? null, handled: p.handled ?? null,
    exception: p.exception ? { type: p.exception.type, value: p.exception.value } : null,
    message: p.message ?? null,
    top_frames: (inApp.length ? inApp : frames).slice(0, 8),
    device: p.device ?? null
  };
}

export const TOOLS: ToolDef[] = [
  {
    name: 'search_issues',
    title: 'Search issues',
    description: 'List error and crash issues, newest activity first, with event and user counts for the last 14 days. Filter by status, project, text, minimum level or release.',
    anyScope: ['issues:read'],
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['unresolved', 'resolved', 'ignored'], description: 'Issue status.' },
        project_id: PROJECT_ID,
        query: { type: 'string', minLength: 1, maxLength: 200, description: 'Text to find in the title, culprit or short id.' },
        min_level: { type: 'string', enum: ['info', 'warning', 'error', 'fatal'], description: 'Only issues at this level or more severe.' },
        release: { type: 'string', minLength: 1, maxLength: 64, description: 'Only issues first or last seen in this release version.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20, description: 'Maximum issues to return (default 20).' }
      },
      additionalProperties: false
    },
    async run(a, { orgId, state, events, now }) {
      const issues = await state.listIssues(orgId, {
        status: a.status as Issue['status'] | undefined, projectId: str(a.project_id), q: str(a.query),
        minLevel: a.min_level as Issue['level'] | undefined, release: str(a.release), limit: int(a.limit, 20)
      });
      const stats = issues.length
        ? await events.issueStats(orgId, { projectId: str(a.project_id), fingerprints: [...new Set(issues.map((i) => i.fingerprint))], from: since(now, STATS_DAYS), limit: 500 })
        : [];
      const byFp = new Map(stats.map((s) => [s.fingerprint, s]));
      return { window_days: STATS_DAYS, count: issues.length, issues: issues.map((i) => ({ ...issueSummary(i), ...statFields(byFp.get(i.fingerprint)) })) };
    }
  },
  {
    name: 'get_issue',
    title: 'Get issue',
    description: 'One issue with 14-day stats, breakdowns by release, OS and device model, and a summary of its latest event.',
    anyScope: ['issues:read'],
    inputSchema: {
      type: 'object',
      properties: { issue_id: { type: 'string', pattern: UUID, description: 'Issue id (UUID) from search_issues.' } },
      required: ['issue_id'],
      additionalProperties: false
    },
    async run(a, { orgId, state, events, now }) {
      const issue = await state.getIssue(orgId, String(a.issue_id));
      if (!issue) throw new ToolError('Issue not found.');
      const from = since(now, STATS_DAYS);
      const [stats, byRelease, byOs, byModel, latest] = await Promise.all([
        events.issueStats(orgId, { projectId: issue.projectId, fingerprints: [issue.fingerprint], from, limit: 1 }),
        events.breakdown(orgId, issue.fingerprint, 'release', from),
        events.breakdown(orgId, issue.fingerprint, 'os', from),
        events.breakdown(orgId, issue.fingerprint, 'model', from),
        events.issueEvents(orgId, { fingerprint: issue.fingerprint, limit: 5 })
      ]);
      const last = latest.find((e) => e.projectId === issue.projectId);
      return {
        issue: { ...issueSummary(issue), ...statFields(stats[0]), ai_summary: issue.aiSummary?.text ?? null },
        window_days: STATS_DAYS,
        breakdowns: { release: byRelease, os: byOs, model: byModel },
        latest_event: last ? eventSummary(last) : null
      };
    }
  },
  {
    name: 'get_event',
    title: 'Get event',
    description: 'One event in full (already scrubbed of personal data at ingest): exception, stack frames, breadcrumbs, device, release and tags.',
    anyScope: ['issues:read'],
    inputSchema: {
      type: 'object',
      properties: { event_id: { type: 'string', pattern: UUID, description: 'Event id (UUID), for example latest_event.event_id from get_issue.' } },
      required: ['event_id'],
      additionalProperties: false
    },
    async run(a, { orgId, state, events }) {
      const [e] = await events.issueEvents(orgId, { eventId: String(a.event_id).toLowerCase(), limit: 1 });
      if (!e) throw new ToolError('Event not found.');
      const issue = (await state.getIssuesByFingerprint(orgId, [e.fingerprint])).find((i) => i.projectId === e.projectId);
      const p = e.payload as Payload;
      const frames = p.exception?.frames ?? [];
      return {
        event_id: e.eventId, issue_id: issue?.id ?? null, issue_short_id: issue?.shortId ?? null, project_id: e.projectId,
        ts: e.ts, level: e.level, type: p.type ?? null, handled: p.handled ?? null, platform: e.platform, environment: p.environment ?? null,
        release: p.release ?? (e.release ? { version: e.release, bundle: e.bundle } : null), screen: e.screen || null,
        exception: p.exception ? {
          type: p.exception.type, value: p.exception.value,
          frames, // innermost first; clipped to 50 by the response limits
          stack: frames.length ? undefined : p.exception.stack
        } : null,
        message: p.message ?? null,
        // Most recent breadcrumbs are the useful ones; keep the last 50.
        breadcrumbs: (p.breadcrumbs ?? []).slice(-50),
        device: p.device ?? null,
        tags: p.tags ?? {},
        has_user: Boolean(e.userId)
      };
    }
  },
  {
    name: 'get_release_health',
    title: 'Get release health',
    description: 'Per-release health over the last N days: events, users affected, users who crashed (fatal), distinct issues, and crash-free rate among affected users.',
    anyScope: ['releases:read'],
    inputSchema: {
      type: 'object',
      properties: {
        project_id: PROJECT_ID,
        days: { type: 'integer', minimum: 1, maximum: 90, default: 14, description: 'Look-back window in days (default 14, max 90).' }
      },
      additionalProperties: false
    },
    async run(a, { orgId, events, now }) {
      const days = int(a.days, 14);
      const rows = await events.releaseHealth(orgId, { projectId: str(a.project_id), from: since(now, days) });
      return {
        days,
        note: 'crash_free_affected_pct counts only users who sent at least one event in the window (no session data yet).',
        releases: rows.map((r) => ({
          release: r.release, bundle: r.bundle, first_seen: r.firstSeen, last_seen: r.lastSeen, events: r.events, issues: r.issues,
          users_affected: r.usersAffected, users_crashed: r.usersCrashed,
          crash_free_affected_pct: r.usersAffected ? Math.round((1 - r.usersCrashed / r.usersAffected) * 10_000) / 100 : null
        }))
      };
    }
  },
  {
    name: 'query_metrics',
    title: 'Query metrics',
    description: "events_over_time: crash and error counts per time bucket (optionally for one issue or project). top_issues: the issues with the most events in the window.",
    anyScope: ['metrics:read'],
    inputSchema: {
      type: 'object',
      properties: {
        metric: { type: 'string', enum: ['events_over_time', 'top_issues'], description: 'Which metric to compute.' },
        project_id: PROJECT_ID,
        issue_id: { type: 'string', pattern: UUID, description: 'Restrict events_over_time to one issue.' },
        days: { type: 'integer', minimum: 1, maximum: 30, default: 7, description: 'Look-back window in days (default 7, max 30).' },
        bucket_minutes: { type: 'integer', minimum: 5, maximum: 1440, description: 'Bucket size for events_over_time (default 60 for up to 2 days, else 1440).' }
      },
      required: ['metric'],
      additionalProperties: false
    },
    async run(a, { orgId, state, events, now }) {
      const days = int(a.days, 7);
      const from = since(now, days);
      let projectId = str(a.project_id);
      if (a.metric === 'top_issues') {
        if (a.issue_id !== undefined || a.bucket_minutes !== undefined) throw new ToolError('issue_id and bucket_minutes are only used with events_over_time.', 'invalid_args');
        const stats = await events.issueStats(orgId, { projectId, from, limit: 20 });
        const issues = await state.getIssuesByFingerprint(orgId, stats.map((s) => s.fingerprint));
        return {
          metric: 'top_issues', days,
          top: stats.map((s) => {
            const i = issues.find((x) => x.fingerprint === s.fingerprint && (!projectId || x.projectId === projectId));
            return { issue_id: i?.id ?? null, short_id: i?.shortId ?? null, title: i?.title ?? null, level: i?.level ?? null, status: i?.status ?? null, events: s.events, users: s.users, last_seen: s.lastSeen };
          })
        };
      }
      let fingerprint: string | undefined;
      if (a.issue_id !== undefined) {
        const issue = await state.getIssue(orgId, String(a.issue_id));
        if (!issue || (projectId && issue.projectId !== projectId)) throw new ToolError('Issue not found.');
        fingerprint = issue.fingerprint;
        projectId = issue.projectId;
      }
      const bucketMinutes = int(a.bucket_minutes, days <= 2 ? 60 : 1440);
      const n = Math.ceil((days * 1440) / bucketMinutes);
      if (n > 1000) throw new ToolError(`That would be ${n} buckets; use a larger bucket_minutes (at most 1000 buckets).`, 'invalid_args');
      const buckets = await events.histogram(orgId, { projectId, fingerprint, from, bucketMinutes });
      const totals = buckets.reduce((t, b) => ({ crashes: t.crashes + b.crashes, errors: t.errors + b.errors }), { crashes: 0, errors: 0 });
      return { metric: 'events_over_time', days, bucket_minutes: bucketMinutes, from, issue_id: a.issue_id ?? null, project_id: projectId ?? null, totals, buckets };
    }
  },
  {
    name: 'list_projects',
    title: 'List projects',
    description: 'Projects in this organisation (id, name, platform). Use the ids to filter other tools.',
    anyScope: READ_SCOPES,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_a, { orgId, state }) {
      const projects = await state.listProjects(orgId);
      return { projects: projects.map((p) => ({ id: p.id, name: p.name, platform: p.platform, created_at: p.createdAt })) };
    }
  },
  {
    name: 'get_uptime_status',
    title: 'Get uptime status',
    description: 'Uptime monitors with their current status and 7-day uptime percentage and average response time.',
    anyScope: ['metrics:read'],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_a, { orgId, state, events, now }) {
      const [monitors, days] = await Promise.all([state.listUptimeMonitors(orgId), events.uptimeSummary(orgId, since(now, 7))]);
      return {
        monitors: monitors.map((m) => {
          const d = days.filter((x) => x.monitorId === m.id);
          const checks = d.reduce((s, x) => s + x.checks, 0);
          const ok = d.reduce((s, x) => s + x.okChecks, 0);
          const ms = checks ? d.reduce((s, x) => s + x.avgMs * x.checks, 0) / checks : null;
          return {
            id: m.id, name: m.name, url: m.url, enabled: m.enabled, status: m.lastStatus, last_checked: m.lastChecked, fail_streak: m.failStreak,
            checks_7d: checks, uptime_7d_pct: checks ? Math.round((ok / checks) * 10_000) / 100 : null, avg_ms_7d: ms === null ? null : Math.round(ms)
          };
        })
      };
    }
  }
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

// What tools/list shows for one tool.
export function describe(t: ToolDef) {
  return { name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, ...TOOL_ANNOTATIONS } };
}

// Audit-friendly view of arguments: known keys only, strings clipped.
export function summarizeArgs(args: unknown): Record<string, unknown> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return { invalid: true };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args).slice(0, 10)) {
    const key = k.slice(0, 32);
    out[key] = typeof v === 'string' ? v.slice(0, 100) : typeof v === 'number' || typeof v === 'boolean' || v === null ? v : `[${Array.isArray(v) ? 'array' : typeof v}]`;
  }
  return out;
}
