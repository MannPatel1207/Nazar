// StateStore over Postgres. Every org-scoped call is one non-interactive transaction:
// set app.org_id (row-level security) + the statements. Works with Neon's HTTP driver
// (serverless, no long-lived connections) and with PGlite in tests.

import type {
  AiSummary, AiTrace, AlertChannel, AlertRule, ApiTokenRecord, DebugFile, Issue, IssueListQuery, IssuePatch,
  IssueSeenInput, IssueSeenOutcome, KeyRecord, McpConnection, OrgSettings, Project, ProjectKey, Scope, StateStore,
  TokenAuth, UptimeMonitor
} from './types.ts';
import { compareVersions, levelRank, randomToken, sha256Hex } from './util.ts';

export type Row = Record<string, unknown>;
export interface Stmt { text: string; params?: unknown[] }
export interface Sql {
  // Runs statements in one transaction. With orgId, app.org_id is set first (RLS).
  run(orgId: string | null, stmts: Stmt[]): Promise<Row[][]>;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

function toIssue(r: Row): Issue {
  return {
    id: String(r.id), orgId: String(r.org_id), projectId: String(r.project_id), fingerprint: String(r.fingerprint),
    shortId: String(r.short_id), type: String(r.type), title: String(r.title), culprit: String(r.culprit),
    level: r.level as Issue['level'], platform: String(r.platform), status: r.status as Issue['status'],
    firstSeen: iso(r.first_seen), lastSeen: iso(r.last_seen), firstRelease: String(r.first_release), lastRelease: String(r.last_release),
    resolvedInRelease: (r.resolved_in_release as string) ?? null, resolvedAt: isoOrNull(r.resolved_at), resolvedBy: (r.resolved_by as string) ?? null,
    regressedAt: isoOrNull(r.regressed_at), assigneeId: (r.assignee_id as string) ?? null,
    aiSummary: (typeof r.ai_summary === 'string' ? JSON.parse(r.ai_summary) : r.ai_summary) as AiSummary | null ?? null
  };
}
const toKey = (r: Row): ProjectKey => ({
  publicKey: String(r.public_key), orgId: String(r.org_id), projectId: String(r.project_id), active: Boolean(r.active),
  allowedOrigins: (r.allowed_origins as string[]) ?? [], allowedBundleIds: (r.allowed_bundle_ids as string[]) ?? [],
  retentionDays: Number(r.retention_days), createdAt: iso(r.created_at ?? new Date(0))
});
const toProject = (r: Row): Project => ({ id: String(r.id), orgId: String(r.org_id), name: String(r.name), platform: String(r.platform), createdAt: iso(r.created_at) });
const toSettings = (r: Row): OrgSettings => ({
  orgId: String(r.org_id), region: String(r.region), plan: String(r.plan), aiEnabled: Boolean(r.ai_enabled),
  aiMonthlyCapInr: Number(r.ai_monthly_cap_inr), aiSpendInrMonth: Number(r.ai_spend_inr_month), aiSpendMonth: String(r.ai_spend_month)
});
const toToken = (r: Row): ApiTokenRecord => ({
  id: String(r.id), orgId: String(r.org_id), userId: String(r.user_id), name: String(r.name), scopes: r.scopes as Scope[],
  lastUsedAt: isoOrNull(r.last_used_at), expiresAt: isoOrNull(r.expires_at), createdAt: iso(r.created_at)
});
const toChannel = (r: Row): AlertChannel => ({ id: String(r.id), orgId: String(r.org_id), kind: r.kind as AlertChannel['kind'], name: String(r.name), configEnc: String(r.config_enc) });
const toRule = (r: Row): AlertRule => ({
  id: String(r.id), orgId: String(r.org_id), name: String(r.name), trigger: r.trigger as AlertRule['trigger'], minLevel: r.min_level as AlertRule['minLevel'],
  projectIds: (r.project_ids as string[]) ?? [], channelIds: ((r.channel_ids as string[]) ?? []).map(String), enabled: Boolean(r.enabled)
});
const toConn = (r: Row): McpConnection => ({
  id: String(r.id), orgId: String(r.org_id), userId: String(r.user_id), name: String(r.name), url: String(r.url),
  tokenEnc: (r.token_enc as string) ?? null, allowedTools: (r.allowed_tools as string[]) ?? [], enabled: Boolean(r.enabled)
});
const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);
const toTrace = (r: Row): AiTrace => ({
  id: String(r.id), orgId: String(r.org_id), userId: (r.user_id as string) ?? null, kind: r.kind as AiTrace['kind'], question: String(r.question),
  answer: (r.answer as string) ?? null, steps: json(r.steps) as AiTrace['steps'], citations: json(r.citations) as AiTrace['citations'], model: String(r.model),
  inputTokens: Number(r.input_tokens), outputTokens: Number(r.output_tokens), costInr: Number(r.cost_inr), createdAt: iso(r.created_at)
});
const toDebug = (r: Row): DebugFile => ({ id: String(r.id), orgId: String(r.org_id), projectId: String(r.project_id), release: String(r.release), name: String(r.name), blobKey: String(r.blob_key), sizeBytes: Number(r.size_bytes) });
const toMonitor = (r: Row): UptimeMonitor => ({
  id: String(r.id), orgId: String(r.org_id), name: String(r.name), url: String(r.url), expectStatus: Number(r.expect_status), keyword: (r.keyword as string) ?? null,
  enabled: Boolean(r.enabled), lastStatus: r.last_status as UptimeMonitor['lastStatus'], lastChecked: isoOrNull(r.last_checked), failStreak: Number(r.fail_streak)
});

const LEVELS = ['info', 'warning', 'error', 'fatal'];
const AUDIT = `insert into audit_log (org_id, actor_id, action, target, meta) values ($1, $2, $3, $4, $5::jsonb)`;

export class PgStateStore implements StateStore {
  private sql: Sql;
  constructor(sql: Sql) { this.sql = sql; }

  private async one(orgId: string | null, text: string, params: unknown[] = []): Promise<Row[]> {
    const [rows] = await this.sql.run(orgId, [{ text, params }]);
    return rows;
  }
  private audited(orgId: string, actorId: string, action: string, target: string, meta: Record<string, unknown>, stmt: Stmt): Promise<Row[][]> {
    return this.sql.run(orgId, [stmt, { text: AUDIT, params: [orgId, actorId, action, target, JSON.stringify(meta)] }]);
  }

  async lookupKey(publicKey: string): Promise<KeyRecord | null> {
    const rows = await this.one(null, 'select * from lookup_project_key($1)', [publicKey]);
    if (!rows[0]) return null;
    const k = toKey(rows[0]);
    return { orgId: k.orgId, projectId: k.projectId, active: k.active, allowedOrigins: k.allowedOrigins, allowedBundleIds: k.allowedBundleIds, retentionDays: k.retentionDays };
  }

  async lookupToken(tokenHash: string): Promise<TokenAuth | null> {
    const rows = await this.one(null, 'select * from lookup_api_token($1)', [tokenHash]);
    const r = rows[0];
    return r ? { tokenId: String(r.id), orgId: String(r.org_id), userId: String(r.user_id), scopes: r.scopes as Scope[] } : null;
  }

  async listAllUptimeMonitors(): Promise<UptimeMonitor[]> {
    return (await this.one(null, 'select * from list_enabled_uptime_monitors()')).map(toMonitor);
  }

  async getOrgSettings(orgId: string): Promise<OrgSettings> {
    const rows = await this.one(orgId, `insert into org_settings (org_id) values ($1) on conflict (org_id) do update set org_id = excluded.org_id returning *`, [orgId]);
    return toSettings(rows[0]);
  }

  async updateOrgSettings(orgId: string, patch: Partial<Pick<OrgSettings, 'aiEnabled' | 'aiMonthlyCapInr'>>, actorId: string): Promise<OrgSettings> {
    await this.getOrgSettings(orgId);
    const [rows] = await this.audited(orgId, actorId, 'org.settings', orgId, patch, {
      text: `update org_settings set ai_enabled = coalesce($2, ai_enabled), ai_monthly_cap_inr = coalesce($3, ai_monthly_cap_inr) where org_id = $1 returning *`,
      params: [orgId, patch.aiEnabled ?? null, patch.aiMonthlyCapInr ?? null]
    });
    return toSettings(rows[0]);
  }

  async addAiSpend(orgId: string, inr: number): Promise<OrgSettings> {
    await this.getOrgSettings(orgId);
    const rows = await this.one(orgId, `update org_settings set
        ai_spend_inr_month = case when ai_spend_month = to_char(now(), 'YYYY-MM') then ai_spend_inr_month + $2 else $2 end,
        ai_spend_month = to_char(now(), 'YYYY-MM')
      where org_id = $1 returning *`, [orgId, inr]);
    return toSettings(rows[0]);
  }

  async listProjects(orgId: string): Promise<Project[]> {
    return (await this.one(orgId, 'select * from projects where org_id = $1 order by created_at', [orgId])).map(toProject);
  }

  async createProject(orgId: string, input: { name: string; platform: string }, actorId: string) {
    const id = 'p_' + randomToken('', 9).replace(/[-_]/g, 'x').slice(0, 12).toLowerCase();
    const publicKey = randomToken('nz_pub_', 18);
    const [p, k] = await this.sql.run(orgId, [
      { text: 'insert into projects (id, org_id, name, platform) values ($1, $2, $3, $4) returning *', params: [id, orgId, input.name, input.platform] },
      { text: 'insert into project_keys (public_key, org_id, project_id) values ($1, $2, $3) returning *', params: [publicKey, orgId, id] },
      { text: AUDIT, params: [orgId, actorId, 'project.create', id, JSON.stringify({ name: input.name })] }
    ]);
    return { project: toProject(p[0]), key: toKey(k[0]) };
  }

  async listKeys(orgId: string, projectId: string): Promise<ProjectKey[]> {
    return (await this.one(orgId, 'select * from project_keys where org_id = $1 and project_id = $2 order by created_at', [orgId, projectId])).map(toKey);
  }

  async updateKey(orgId: string, publicKey: string, patch: Partial<Pick<ProjectKey, 'active' | 'allowedOrigins' | 'allowedBundleIds' | 'retentionDays'>>, actorId: string) {
    const [rows] = await this.audited(orgId, actorId, 'key.update', publicKey.slice(0, 12), patch as Record<string, unknown>, {
      text: `update project_keys set active = coalesce($3, active), allowed_origins = coalesce($4, allowed_origins),
             allowed_bundle_ids = coalesce($5, allowed_bundle_ids), retention_days = coalesce($6, retention_days)
             where org_id = $1 and public_key = $2 returning *`,
      params: [orgId, publicKey, patch.active ?? null, patch.allowedOrigins ?? null, patch.allowedBundleIds ?? null, patch.retentionDays ?? null]
    });
    return rows[0] ? toKey(rows[0]) : null;
  }

  async createKey(orgId: string, projectId: string, actorId: string): Promise<ProjectKey> {
    const publicKey = randomToken('nz_pub_', 18);
    // Copies settings from the newest key of the project; inserts nothing if the project is not in this org.
    const [rows] = await this.audited(orgId, actorId, 'key.create', projectId, {}, {
      text: `insert into project_keys (public_key, org_id, project_id, allowed_origins, allowed_bundle_ids, retention_days)
             select $3, p.org_id, p.id,
                    coalesce(k.allowed_origins, '{}'), coalesce(k.allowed_bundle_ids, '{}'), coalesce(k.retention_days, 30)
             from projects p
             left join lateral (select * from project_keys where project_id = p.id order by created_at desc limit 1) k on true
             where p.org_id = $1 and p.id = $2
             returning *`,
      params: [orgId, projectId, publicKey]
    });
    if (!rows[0]) throw new Error('project not found for org');
    return toKey(rows[0]);
  }

  async issueSeen(input: IssueSeenInput): Promise<{ issue: Issue; outcome: IssueSeenOutcome }> {
    const { orgId } = input;
    const rows = await this.one(orgId, `
      insert into issues (org_id, project_id, fingerprint, short_id, type, title, culprit, level, platform,
                          first_seen, last_seen, first_release, last_release)
      select $1, p.id, $3,
             coalesce(nullif(upper(left(regexp_replace(p.name, '[^A-Za-z]', '', 'g'), 4)), ''), 'ISS') || '-' || upper(left(md5($3), 4)),
             $4, $5, $6, $7, $8, $9::timestamptz, $9::timestamptz, $10, $10
      from projects p where p.id = $2 and p.org_id = $1
      on conflict (project_id, fingerprint) do update set
        last_seen = greatest(issues.last_seen, excluded.last_seen),
        last_release = case when excluded.last_seen >= issues.last_seen then excluded.last_release else issues.last_release end,
        level = case when array_position($11::text[], excluded.level) > array_position($11::text[], issues.level) then excluded.level else issues.level end
      returning *, (xmax = 0) as inserted`,
      [orgId, input.projectId, input.fingerprint, input.type, input.title.slice(0, 500), input.culprit.slice(0, 500), input.level, input.platform, input.ts, input.release, LEVELS]);
    if (!rows[0]) throw new Error('project not found for org');
    let issue = toIssue(rows[0]);
    if (rows[0].inserted) return { issue, outcome: 'created' };
    if (issue.status === 'ignored') return { issue, outcome: 'ignored' };
    if (issue.status === 'resolved' && shouldRegress(issue, input.release, input.ts)) {
      const upd = await this.one(orgId, `update issues set status = 'unresolved', regressed_at = now(), resolved_at = null
        where org_id = $1 and id = $2 and status = 'resolved' returning *`, [orgId, issue.id]);
      if (upd[0]) return { issue: toIssue(upd[0]), outcome: 'regressed' };
      issue = (await this.getIssue(orgId, issue.id)) ?? issue;
    }
    return { issue, outcome: 'existing' };
  }

  async listIssues(orgId: string, q: IssueListQuery): Promise<Issue[]> {
    const params: unknown[] = [orgId];
    const where = ['org_id = $1', 'merged_into is null'];
    // Each value is pushed once and referenced as $n; `?` marks every place it is used.
    const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replaceAll('?', '$' + params.length)); };
    if (q.projectId) add('project_id = ?', q.projectId);
    if (q.status) add('status = ?', q.status);
    if (q.minLevel) add(`array_position(array['info','warning','error','fatal'], level) >= ?`, levelRank(q.minLevel) + 1);
    if (q.release) add('(first_release = ? or last_release = ?)', q.release);
    if (q.q) add('(title ilike ? or culprit ilike ? or short_id ilike ?)', '%' + q.q.slice(0, 200).replace(/[\\%_]/g, (c) => '\\' + c) + '%');
    if (q.before) add('last_seen < ?::timestamptz', q.before);
    params.push(Math.min(Math.max(q.limit ?? 50, 1), 200));
    const rows = await this.one(orgId, `select * from issues where ${where.join(' and ')} order by last_seen desc limit $${params.length}`, params);
    return rows.map(toIssue);
  }

  async getIssue(orgId: string, id: string): Promise<Issue | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const rows = await this.one(orgId, 'select * from issues where org_id = $1 and id = $2', [orgId, id]);
    return rows[0] ? toIssue(rows[0]) : null;
  }

  async getIssuesByFingerprint(orgId: string, fingerprints: string[]): Promise<Issue[]> {
    if (fingerprints.length === 0) return [];
    return (await this.one(orgId, 'select * from issues where org_id = $1 and fingerprint = any($2::text[])', [orgId, fingerprints])).map(toIssue);
  }

  async updateIssue(orgId: string, id: string, patch: IssuePatch, actorId: string): Promise<Issue | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const resolving = patch.status === 'resolved';
    const [rows] = await this.audited(orgId, actorId, 'issue.update', id, patch as Record<string, unknown>, {
      text: `update issues set
          status = coalesce($3, status),
          assignee_id = case when $4::boolean then $5 else assignee_id end,
          resolved_in_release = case when $3 = 'resolved' then $6 when $3 is not null then null else resolved_in_release end,
          resolved_at = case when $3 = 'resolved' then now() when $3 is not null then null else resolved_at end,
          resolved_by = case when $3 = 'resolved' then $7 when $3 is not null then null else resolved_by end
        where org_id = $1 and id = $2 returning *`,
      params: [orgId, id, patch.status ?? null, 'assigneeId' in patch, patch.assigneeId ?? null, resolving ? patch.resolvedInRelease ?? null : null, actorId]
    });
    return rows[0] ? toIssue(rows[0]) : null;
  }

  async setIssueAiSummary(orgId: string, id: string, summary: AiSummary): Promise<void> {
    await this.one(orgId, 'update issues set ai_summary = $3::jsonb where org_id = $1 and id = $2', [orgId, id, JSON.stringify(summary)]);
  }

  async createApiToken(orgId: string, userId: string, name: string, scopes: Scope[], expiresAt: string | null = null) {
    const token = randomToken('nz_tok_', 24);
    const [rows] = await this.audited(orgId, userId, 'token.create', name, { scopes }, {
      text: 'insert into api_tokens (org_id, user_id, name, token_hash, scopes, expires_at) values ($1, $2, $3, $4, $5, $6) returning *',
      params: [orgId, userId, name, await sha256Hex(token), scopes, expiresAt]
    });
    return { token, record: toToken(rows[0]) };
  }

  async listApiTokens(orgId: string): Promise<ApiTokenRecord[]> {
    return (await this.one(orgId, 'select * from api_tokens where org_id = $1 and revoked_at is null order by created_at desc', [orgId])).map(toToken);
  }

  async revokeApiToken(orgId: string, id: string, actorId: string): Promise<boolean> {
    const [rows] = await this.audited(orgId, actorId, 'token.revoke', id, {}, {
      text: 'update api_tokens set revoked_at = now() where org_id = $1 and id = $2 and revoked_at is null returning id', params: [orgId, id]
    });
    return rows.length > 0;
  }

  async touchApiToken(orgId: string, id: string): Promise<void> {
    await this.one(orgId, 'update api_tokens set last_used_at = now() where org_id = $1 and id = $2', [orgId, id]);
  }

  async listAlertChannels(orgId: string) { return (await this.one(orgId, 'select * from alert_channels where org_id = $1 order by created_at', [orgId])).map(toChannel); }

  async createAlertChannel(orgId: string, input: { kind: AlertChannel['kind']; name: string; configEnc: string }, actorId: string) {
    const [rows] = await this.audited(orgId, actorId, 'alert_channel.create', input.name, { kind: input.kind }, {
      text: 'insert into alert_channels (org_id, kind, name, config_enc) values ($1, $2, $3, $4) returning *', params: [orgId, input.kind, input.name, input.configEnc]
    });
    return toChannel(rows[0]);
  }

  async updateAlertChannel(orgId: string, id: string, patch: Partial<Pick<AlertChannel, 'name' | 'configEnc'>>, actorId: string) {
    if (!UUID.test(id)) return null;
    const [rows] = await this.audited(orgId, actorId, 'alert_channel.update', id, { name: patch.name, configChanged: patch.configEnc !== undefined }, {
      text: 'update alert_channels set name = coalesce($3, name), config_enc = coalesce($4, config_enc) where org_id = $1 and id = $2 returning *',
      params: [orgId, id, patch.name ?? null, patch.configEnc ?? null]
    });
    return rows[0] ? toChannel(rows[0]) : null;
  }

  async deleteAlertChannel(orgId: string, id: string, actorId: string) {
    if (!UUID.test(id)) return false;
    const [, rows] = await this.sql.run(orgId, [
      { text: 'update alert_rules set channel_ids = array_remove(channel_ids, $2::uuid) where org_id = $1 and $2::uuid = any(channel_ids)', params: [orgId, id] },
      { text: 'delete from alert_channels where org_id = $1 and id = $2 returning id', params: [orgId, id] },
      { text: AUDIT, params: [orgId, actorId, 'alert_channel.delete', id, '{}'] }
    ]);
    return rows.length > 0;
  }

  async listAlertRules(orgId: string) { return (await this.one(orgId, 'select * from alert_rules where org_id = $1 order by created_at', [orgId])).map(toRule); }

  async createAlertRule(orgId: string, input: Omit<AlertRule, 'id' | 'orgId'>, actorId: string) {
    const [rows] = await this.audited(orgId, actorId, 'alert_rule.create', input.name, { trigger: input.trigger }, {
      text: 'insert into alert_rules (org_id, name, trigger, min_level, project_ids, channel_ids, enabled) values ($1, $2, $3, $4, $5, $6::uuid[], $7) returning *',
      params: [orgId, input.name, input.trigger, input.minLevel, input.projectIds, input.channelIds, input.enabled]
    });
    return toRule(rows[0]);
  }

  async updateAlertRule(orgId: string, id: string, patch: Partial<Omit<AlertRule, 'id' | 'orgId'>>, actorId: string) {
    if (!UUID.test(id)) return null;
    const [rows] = await this.audited(orgId, actorId, 'alert_rule.update', id, patch as Record<string, unknown>, {
      text: `update alert_rules set name = coalesce($3, name), trigger = coalesce($4, trigger), min_level = coalesce($5, min_level),
             project_ids = coalesce($6, project_ids), channel_ids = coalesce($7::uuid[], channel_ids), enabled = coalesce($8, enabled)
             where org_id = $1 and id = $2 returning *`,
      params: [orgId, id, patch.name ?? null, patch.trigger ?? null, patch.minLevel ?? null, patch.projectIds ?? null, patch.channelIds ?? null, patch.enabled ?? null]
    });
    return rows[0] ? toRule(rows[0]) : null;
  }

  async deleteAlertRule(orgId: string, id: string, actorId: string) {
    if (!UUID.test(id)) return false;
    const [rows] = await this.audited(orgId, actorId, 'alert_rule.delete', id, {}, { text: 'delete from alert_rules where org_id = $1 and id = $2 returning id', params: [orgId, id] });
    return rows.length > 0;
  }

  async listMcpConnections(orgId: string, userId?: string) {
    const rows = userId
      ? await this.one(orgId, 'select * from mcp_connections where org_id = $1 and user_id = $2 order by created_at', [orgId, userId])
      : await this.one(orgId, 'select * from mcp_connections where org_id = $1 order by created_at', [orgId]);
    return rows.map(toConn);
  }

  async createMcpConnection(orgId: string, input: Omit<McpConnection, 'id' | 'orgId'>, actorId: string) {
    if (!/^https:\/\//.test(input.url)) throw new Error('MCP server URL must use https');
    const [rows] = await this.audited(orgId, actorId, 'mcp_connection.create', input.name, { url: input.url }, {
      text: 'insert into mcp_connections (org_id, user_id, name, url, token_enc, allowed_tools, enabled) values ($1, $2, $3, $4, $5, $6, $7) returning *',
      params: [orgId, input.userId, input.name, input.url, input.tokenEnc, input.allowedTools, input.enabled]
    });
    return toConn(rows[0]);
  }

  async deleteMcpConnection(orgId: string, id: string, actorId: string) {
    const [rows] = await this.audited(orgId, actorId, 'mcp_connection.delete', id, {}, { text: 'delete from mcp_connections where org_id = $1 and id = $2 returning id', params: [orgId, id] });
    return rows.length > 0;
  }

  async insertTrace(t: Omit<AiTrace, 'id' | 'createdAt'>): Promise<AiTrace> {
    const rows = await this.one(t.orgId, `insert into ai_traces (org_id, user_id, kind, question, answer, steps, citations, model, input_tokens, output_tokens, cost_inr)
      values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11) returning *`,
      [t.orgId, t.userId, t.kind, t.question, t.answer, JSON.stringify(t.steps), JSON.stringify(t.citations), t.model, t.inputTokens, t.outputTokens, t.costInr]);
    return toTrace(rows[0]);
  }

  async getTrace(orgId: string, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const rows = await this.one(orgId, 'select * from ai_traces where org_id = $1 and id = $2', [orgId, id]);
    return rows[0] ? toTrace(rows[0]) : null;
  }

  async listTraces(orgId: string, limit = 20) { return (await this.one(orgId, 'select * from ai_traces where org_id = $1 order by created_at desc limit $2', [orgId, limit])).map(toTrace); }

  async addDebugFile(orgId: string, input: Omit<DebugFile, 'id' | 'orgId'>) {
    const rows = await this.one(orgId, `insert into debug_files (org_id, project_id, release, name, blob_key, size_bytes) values ($1, $2, $3, $4, $5, $6)
      on conflict (project_id, release, name) do update set blob_key = excluded.blob_key, size_bytes = excluded.size_bytes, created_at = now() returning *`,
      [orgId, input.projectId, input.release, input.name, input.blobKey, input.sizeBytes]);
    return toDebug(rows[0]);
  }

  async findDebugFiles(orgId: string, projectId: string, release: string) {
    return (await this.one(orgId, 'select * from debug_files where org_id = $1 and project_id = $2 and release = $3', [orgId, projectId, release])).map(toDebug);
  }

  async listUptimeMonitors(orgId: string) { return (await this.one(orgId, 'select * from uptime_monitors where org_id = $1 order by created_at', [orgId])).map(toMonitor); }

  async createUptimeMonitor(orgId: string, input: { name: string; url: string; expectStatus?: number; keyword?: string | null }, actorId: string) {
    if (!/^https:\/\//.test(input.url)) throw new Error('uptime URL must use https');
    const [rows] = await this.audited(orgId, actorId, 'uptime.create', input.name, { url: input.url }, {
      text: 'insert into uptime_monitors (org_id, name, url, expect_status, keyword) values ($1, $2, $3, $4, $5) returning *',
      params: [orgId, input.name, input.url, input.expectStatus ?? 200, input.keyword ?? null]
    });
    return toMonitor(rows[0]);
  }

  async updateUptimeMonitor(orgId: string, id: string, patch: Partial<Pick<UptimeMonitor, 'name' | 'url' | 'expectStatus' | 'keyword' | 'enabled'>>, actorId: string) {
    if (!UUID.test(id)) return null;
    if (patch.url !== undefined && !/^https:\/\//.test(patch.url)) throw new Error('uptime URL must use https');
    const keywordSet = 'keyword' in patch;
    const [rows] = await this.audited(orgId, actorId, 'uptime.update', id, patch as Record<string, unknown>, {
      text: `update uptime_monitors set name = coalesce($3, name), url = coalesce($4, url), expect_status = coalesce($5, expect_status),
             keyword = case when $6::boolean then $7 else keyword end, enabled = coalesce($8, enabled),
             fail_streak = case when $4 is not null and $4 <> url then 0 else fail_streak end,
             last_status = case when $4 is not null and $4 <> url then 'unknown' else last_status end
             where org_id = $1 and id = $2 returning *`,
      params: [orgId, id, patch.name ?? null, patch.url ?? null, patch.expectStatus ?? null, keywordSet, patch.keyword ?? null, patch.enabled ?? null]
    });
    return rows[0] ? toMonitor(rows[0]) : null;
  }

  async deleteUptimeMonitor(orgId: string, id: string, actorId: string) {
    if (!UUID.test(id)) return false;
    const [rows] = await this.audited(orgId, actorId, 'uptime.delete', id, {}, { text: 'delete from uptime_monitors where org_id = $1 and id = $2 returning id', params: [orgId, id] });
    return rows.length > 0;
  }

  async recordUptimeResult(orgId: string, id: string, ok: boolean) {
    const rows = await this.one(orgId, `update uptime_monitors set last_checked = now(),
        fail_streak = case when $3 then 0 else fail_streak + 1 end,
        last_status = case when $3 then 'up' when fail_streak + 1 >= 2 then 'down' else last_status end
      where org_id = $1 and id = $2 returning *`, [orgId, id, ok]);
    return rows[0] ? toMonitor(rows[0]) : null;
  }

  async audit(orgId: string, actorId: string, action: string, target: string, meta: Record<string, unknown> = {}) {
    await this.one(orgId, AUDIT, [orgId, actorId, action, target, JSON.stringify(meta)]);
  }

  async listAudit(orgId: string, limit = 100) {
    return (await this.one(orgId, 'select * from audit_log where org_id = $1 order by at desc limit $2', [orgId, limit]))
      .map((r) => ({ actorId: String(r.actor_id), action: String(r.action), target: String(r.target), meta: r.meta, at: iso(r.at) }));
  }
}

// A resolved issue reopens when a new event arrives after it was resolved, unless the
// event comes from a release older than the one the fix shipped in ("resolve in next release").
const UUID = /^[0-9a-f-]{36}$/i;

export function shouldRegress(issue: Issue, release: string, ts: string): boolean {
  if (issue.resolvedAt && Date.parse(ts) <= Date.parse(issue.resolvedAt)) return false;
  if (!issue.resolvedInRelease) return true;
  if (!release) return false;
  return compareVersions(release, issue.resolvedInRelease) >= 0;
}
