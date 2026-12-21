// Nazar's own read-only tools for Ask Nazar and AI triage. They run in our process (client tools),
// always with the orgId of the signed-in user, never one the model supplies. Every string that
// came from end-user devices is fenced as untrusted data before the model sees it.

import type Anthropic from '@anthropic-ai/sdk';
import type { Citation, EventQuery, Issue, StateStore } from '../../stores/src/index.ts';

export interface ToolCtx {
  orgId: string;
  state: StateStore;
  events: EventQuery;
  now: Date;
  dashboardUrl: string;
  sources: Citation[];   // grows as tools run; tool results tell the model each source's number
  fenceNonce: string;
}

const days = (n: number, now: Date) => new Date(now.getTime() - n * 86_400_000).toISOString();
const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => (typeof v === 'number' && Number.isInteger(v) ? Math.min(Math.max(v, lo), hi) : dflt);
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : undefined);

// Wraps untrusted text. The closing marker carries a per-request nonce the data cannot know, and
// any marker-looking text inside the data is neutralised.
export function fence(nonce: string, data: unknown): string {
  const text = (typeof data === 'string' ? data : JSON.stringify(data, null, 1)).replace(/<\/?untrusted-data[^>]*>/gi, '[marker removed]');
  return `<untrusted-data id="${nonce}">\n${text}\n</untrusted-data id="${nonce}">`;
}

function addSource(ctx: ToolCtx, label: string, ref: string): number {
  const existing = ctx.sources.find((s) => s.ref === ref);
  if (existing) return existing.n;
  const n = ctx.sources.length + 1;
  ctx.sources.push({ n, label: label.slice(0, 160), source: 'nazar', ref });
  return n;
}

const issueUrl = (ctx: ToolCtx, id: string) => `${ctx.dashboardUrl.replace(/\/$/, '')}/issues/${id}`;

function issueBrief(i: Issue) {
  return { issue_id: i.id, short_id: i.shortId, title: i.title, culprit: i.culprit, level: i.level, status: i.status, platform: i.platform, first_release: i.firstRelease, last_release: i.lastRelease };
}

const obj = (properties: Record<string, unknown>, required: string[] = []): Anthropic.Tool.InputSchema =>
  ({ type: 'object', properties, required, additionalProperties: false }) as Anthropic.Tool.InputSchema;

export const NAZAR_TOOLS: Anthropic.Tool[] = [
  {
    name: 'search_issues',
    description: 'Search this organization\'s error issues. Returns issues with event and affected-user counts for the time window, most events first. Use it to find issues by text, release, status or severity.',
    input_schema: obj({
      query: { type: 'string', description: 'Text to match in title, culprit or short id' },
      status: { type: 'string', enum: ['unresolved', 'resolved', 'ignored'] },
      release: { type: 'string', description: 'App version, e.g. 1.4.2' },
      min_level: { type: 'string', enum: ['info', 'warning', 'error', 'fatal'] },
      days: { type: 'integer', description: 'Time window in days (1-90), default 14' },
      limit: { type: 'integer', description: 'Max issues (1-25), default 10' }
    }),
    strict: true
  },
  {
    name: 'get_issue',
    description: 'Full detail of one issue: counts, breakdown by release, OS and device model, and its latest event (stack frames, breadcrumbs, device, release).',
    input_schema: obj({ issue_id: { type: 'string' } }, ['issue_id']),
    strict: true
  },
  {
    name: 'get_event',
    description: 'One event by id with its full scrubbed payload.',
    input_schema: obj({ event_id: { type: 'string' } }, ['event_id']),
    strict: true
  },
  {
    name: 'get_release_health',
    description: 'Per release and OTA bundle: events, affected users, users who crashed, distinct issues. Use it to compare releases.',
    input_schema: obj({ days: { type: 'integer', description: '1-90, default 14' } }),
    strict: true
  },
  {
    name: 'events_over_time',
    description: 'Crashes and errors per time bucket for the whole org or one issue. Use it to find when something started.',
    input_schema: obj({
      issue_id: { type: 'string' },
      days: { type: 'integer', description: '1-30, default 2' },
      bucket_minutes: { type: 'integer', description: '5-1440, default 60' }
    }),
    strict: true
  }
];

export async function runNazarTool(name: string, input: Record<string, unknown>, ctx: ToolCtx): Promise<{ text: string; summary: string; isError?: boolean }> {
  const { state, events, orgId, now } = ctx;
  switch (name) {
    case 'search_issues': {
      const window = clampInt(input.days, 1, 90, 14);
      const limit = clampInt(input.limit, 1, 25, 10);
      const issues = await state.listIssues(orgId, {
        q: str(input.query), status: input.status as Issue['status'] | undefined, release: str(input.release, 64),
        minLevel: input.min_level as Issue['level'] | undefined, limit: 100
      });
      const stats = await events.issueStats(orgId, { fingerprints: issues.map((i) => i.fingerprint), from: days(window, now) });
      const byFp = new Map(stats.map((s) => [s.fingerprint, s]));
      const rows = issues
        .map((i) => ({ ...issueBrief(i), events: byFp.get(i.fingerprint)?.events ?? 0, users: byFp.get(i.fingerprint)?.users ?? 0, last_seen: byFp.get(i.fingerprint)?.lastSeen ?? i.lastSeen }))
        .sort((a, b) => b.events - a.events)
        .slice(0, limit)
        .map((r) => ({ source: addSource(ctx, `Issue ${r.short_id}`, issueUrl(ctx, r.issue_id)), ...r }));
      return { text: `${rows.length} issues in the last ${window} days.\n${fence(ctx.fenceNonce, rows)}`, summary: `${rows.length} issues` };
    }
    case 'get_issue': {
      const issue = await state.getIssue(orgId, String(input.issue_id ?? ''));
      if (!issue) return { text: 'No issue with that id in this organization.', summary: 'not found', isError: true };
      const from = days(30, now);
      const [stat] = await events.issueStats(orgId, { fingerprints: [issue.fingerprint], from });
      const [release, os, model] = await Promise.all((['release', 'os', 'model'] as const).map((d) => events.breakdown(orgId, issue.fingerprint, d, from)));
      const [latest] = await events.issueEvents(orgId, { fingerprint: issue.fingerprint, limit: 1 });
      const n = addSource(ctx, `Issue ${issue.shortId}: ${issue.title}`, issueUrl(ctx, issue.id));
      const p = (latest?.payload ?? {}) as Record<string, unknown>;
      const body = {
        source: n, ...issueBrief(issue), resolved_in_release: issue.resolvedInRelease, regressed_at: issue.regressedAt,
        events_30d: stat?.events ?? 0, users_30d: stat?.users ?? 0, first_seen: stat?.firstSeen ?? issue.firstSeen, last_seen: stat?.lastSeen ?? issue.lastSeen,
        by_release: release, by_os: os, by_model: model,
        latest_event: latest ? { event_id: latest.eventId, ts: latest.ts, release: latest.release, bundle: latest.bundle, screen: latest.screen,
          exception: p.exception, breadcrumbs: Array.isArray(p.breadcrumbs) ? (p.breadcrumbs as unknown[]).slice(-20) : [], device: p.device, tags: p.tags } : null
      };
      return { text: fence(ctx.fenceNonce, body).slice(0, 30_000), summary: `${issue.shortId}: ${stat?.events ?? 0} events, ${stat?.users ?? 0} users` };
    }
    case 'get_event': {
      const [ev] = await events.issueEvents(orgId, { eventId: String(input.event_id ?? '').toLowerCase(), limit: 1 });
      if (!ev) return { text: 'No event with that id in this organization.', summary: 'not found', isError: true };
      const [issue] = await state.getIssuesByFingerprint(orgId, [ev.fingerprint]);
      const n = addSource(ctx, `Event ${ev.eventId.slice(0, 8)}`, issue ? `${issueUrl(ctx, issue.id)}?event=${ev.eventId}` : ev.eventId);
      return { text: fence(ctx.fenceNonce, { source: n, ...ev }).slice(0, 30_000), summary: `event ${ev.eventId.slice(0, 8)}` };
    }
    case 'get_release_health': {
      const window = clampInt(input.days, 1, 90, 14);
      const rows = await events.releaseHealth(orgId, { from: days(window, now) });
      const n = addSource(ctx, `Release health, last ${window} days`, `${ctx.dashboardUrl.replace(/\/$/, '')}/releases`);
      return { text: fence(ctx.fenceNonce, { source: n, releases: rows }), summary: `${rows.length} releases` };
    }
    case 'events_over_time': {
      const window = clampInt(input.days, 1, 30, 2);
      const bucket = clampInt(input.bucket_minutes, 5, 1440, 60);
      let fingerprint: string | undefined;
      let label = 'All errors over time';
      if (input.issue_id) {
        const issue = await state.getIssue(orgId, String(input.issue_id));
        if (!issue) return { text: 'No issue with that id in this organization.', summary: 'not found', isError: true };
        fingerprint = issue.fingerprint;
        label = `Issue ${issue.shortId} over time`;
      }
      const rows = await events.histogram(orgId, { fingerprint, from: days(window, now), bucketMinutes: bucket });
      const n = addSource(ctx, label, `${ctx.dashboardUrl.replace(/\/$/, '')}/`);
      return { text: JSON.stringify({ source: n, bucket_minutes: bucket, buckets: rows }), summary: `${rows.length} buckets` };
    }
    default:
      return { text: `Unknown tool ${name}`, summary: 'unknown tool', isError: true };
  }
}
