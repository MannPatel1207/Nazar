// Store interfaces (ADR 0002). Every service talks to storage only through these, so a free-tier
// implementation (Neon, Tinybird, R2, Queues) can later be swapped for a scale one.

export type Level = 'fatal' | 'error' | 'warning' | 'info';
export type IssueStatus = 'unresolved' | 'resolved' | 'ignored';
export type Scope = 'issues:read' | 'issues:write' | 'releases:read' | 'metrics:read' | 'debug-files:write';
export const ALL_SCOPES: Scope[] = ['issues:read', 'issues:write', 'releases:read', 'metrics:read', 'debug-files:write'];

export interface KeyRecord {
  orgId: string;
  projectId: string;
  active: boolean;
  allowedOrigins: string[];
  allowedBundleIds: string[];
  retentionDays: number;
}

export interface Project { id: string; orgId: string; name: string; platform: string; createdAt: string }
export interface ProjectKey extends KeyRecord { publicKey: string; createdAt: string }

export interface Issue {
  id: string;
  orgId: string;
  projectId: string;
  fingerprint: string;
  shortId: string;
  type: string;
  title: string;
  culprit: string;
  level: Level;
  platform: string;
  status: IssueStatus;
  firstSeen: string;
  lastSeen: string;
  firstRelease: string;
  lastRelease: string;
  resolvedInRelease: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  regressedAt: string | null;
  assigneeId: string | null;
  aiSummary: AiSummary | null;
}
export interface AiSummary { text: string; citations: Citation[]; traceId: string; at: string }
export interface Citation { n: number; label: string; source: string; ref: string }

export interface IssueSeenInput {
  orgId: string;
  projectId: string;
  fingerprint: string;
  type: string;
  title: string;
  culprit: string;
  level: Level;
  platform: string;
  release: string;
  ts: string;
}
export type IssueSeenOutcome = 'created' | 'regressed' | 'existing' | 'ignored';

export interface IssueListQuery {
  projectId?: string;
  status?: IssueStatus;
  minLevel?: Level;
  release?: string;
  q?: string;
  limit?: number;
  before?: string; // last_seen cursor (ISO)
}
export interface IssuePatch { status?: IssueStatus; assigneeId?: string | null; resolvedInRelease?: string | null }

export interface ApiTokenRecord { id: string; orgId: string; userId: string; name: string; scopes: Scope[]; lastUsedAt: string | null; expiresAt: string | null; createdAt: string }
export interface TokenAuth { tokenId: string; orgId: string; userId: string; scopes: Scope[] }

export interface OrgSettings { orgId: string; region: string; plan: string; aiEnabled: boolean; aiMonthlyCapInr: number; aiSpendInrMonth: number; aiSpendMonth: string }

export type ChannelKind = 'slack' | 'discord' | 'telegram' | 'email' | 'webhook';
export interface AlertChannel { id: string; orgId: string; kind: ChannelKind; name: string; configEnc: string }
export type AlertTrigger = 'new_issue' | 'regression' | 'uptime_down';
export interface AlertRule { id: string; orgId: string; name: string; trigger: AlertTrigger; minLevel: Level; projectIds: string[]; channelIds: string[]; enabled: boolean }

export interface McpConnection { id: string; orgId: string; userId: string; name: string; url: string; tokenEnc: string | null; allowedTools: string[]; enabled: boolean }

export interface TraceStep { tool: string; server: string; input: unknown; output: string; ms: number; error?: string }
export interface AiTrace {
  id: string;
  orgId: string;
  userId: string | null;
  kind: 'ask' | 'triage';
  question: string;
  answer: string | null;
  steps: TraceStep[];
  citations: Citation[];
  model: string;
  inputTokens: number;
  outputTokens: number;
  costInr: number;
  createdAt: string;
}

export interface DebugFile { id: string; orgId: string; projectId: string; release: string; name: string; blobKey: string; sizeBytes: number }
export interface UptimeMonitor { id: string; orgId: string; name: string; url: string; expectStatus: number; keyword: string | null; enabled: boolean; lastStatus: 'up' | 'down' | 'unknown'; lastChecked: string | null; failStreak: number }

export interface StateStore {
  // Privileged lookups (ingest, MCP auth, cron) before an org is known.
  lookupKey(publicKey: string): Promise<KeyRecord | null>;
  lookupToken(tokenHash: string): Promise<TokenAuth | null>;
  listAllUptimeMonitors(): Promise<UptimeMonitor[]>;

  // Org-scoped. Every method filters by orgId and runs under row-level security.
  getOrgSettings(orgId: string): Promise<OrgSettings>;
  updateOrgSettings(orgId: string, patch: Partial<Pick<OrgSettings, 'aiEnabled' | 'aiMonthlyCapInr'>>, actorId: string): Promise<OrgSettings>;
  addAiSpend(orgId: string, inr: number): Promise<OrgSettings>;

  listProjects(orgId: string): Promise<Project[]>;
  createProject(orgId: string, input: { name: string; platform: string }, actorId: string): Promise<{ project: Project; key: ProjectKey }>;
  listKeys(orgId: string, projectId: string): Promise<ProjectKey[]>;
  updateKey(orgId: string, publicKey: string, patch: Partial<Pick<ProjectKey, 'active' | 'allowedOrigins' | 'allowedBundleIds' | 'retentionDays'>>, actorId: string): Promise<ProjectKey | null>;
  // Rotation: adds a new active key and copies the newest key's origin/bundle/retention settings.
  // The old key stays active until the caller deactivates it, so apps can roll over without loss.
  createKey(orgId: string, projectId: string, actorId: string): Promise<ProjectKey>;

  issueSeen(input: IssueSeenInput): Promise<{ issue: Issue; outcome: IssueSeenOutcome }>;
  listIssues(orgId: string, q: IssueListQuery): Promise<Issue[]>;
  getIssue(orgId: string, id: string): Promise<Issue | null>;
  getIssuesByFingerprint(orgId: string, fingerprints: string[]): Promise<Issue[]>;
  updateIssue(orgId: string, id: string, patch: IssuePatch, actorId: string): Promise<Issue | null>;
  setIssueAiSummary(orgId: string, id: string, summary: AiSummary): Promise<void>;

  createApiToken(orgId: string, userId: string, name: string, scopes: Scope[], expiresAt?: string | null): Promise<{ token: string; record: ApiTokenRecord }>;
  listApiTokens(orgId: string): Promise<ApiTokenRecord[]>;
  revokeApiToken(orgId: string, id: string, actorId: string): Promise<boolean>;
  touchApiToken(orgId: string, id: string): Promise<void>;

  listAlertChannels(orgId: string): Promise<AlertChannel[]>;
  createAlertChannel(orgId: string, input: { kind: ChannelKind; name: string; configEnc: string }, actorId: string): Promise<AlertChannel>;
  updateAlertChannel(orgId: string, id: string, patch: Partial<Pick<AlertChannel, 'name' | 'configEnc'>>, actorId: string): Promise<AlertChannel | null>;
  deleteAlertChannel(orgId: string, id: string, actorId: string): Promise<boolean>;
  listAlertRules(orgId: string): Promise<AlertRule[]>;
  createAlertRule(orgId: string, input: Omit<AlertRule, 'id' | 'orgId'>, actorId: string): Promise<AlertRule>;
  updateAlertRule(orgId: string, id: string, patch: Partial<Omit<AlertRule, 'id' | 'orgId'>>, actorId: string): Promise<AlertRule | null>;
  deleteAlertRule(orgId: string, id: string, actorId: string): Promise<boolean>;

  listMcpConnections(orgId: string, userId?: string): Promise<McpConnection[]>;
  createMcpConnection(orgId: string, input: Omit<McpConnection, 'id' | 'orgId'>, actorId: string): Promise<McpConnection>;
  deleteMcpConnection(orgId: string, id: string, actorId: string): Promise<boolean>;

  insertTrace(trace: Omit<AiTrace, 'id' | 'createdAt'>): Promise<AiTrace>;
  getTrace(orgId: string, id: string): Promise<AiTrace | null>;
  listTraces(orgId: string, limit?: number): Promise<AiTrace[]>;

  addDebugFile(orgId: string, input: Omit<DebugFile, 'id' | 'orgId'>): Promise<DebugFile>;
  findDebugFiles(orgId: string, projectId: string, release: string): Promise<DebugFile[]>;

  listUptimeMonitors(orgId: string): Promise<UptimeMonitor[]>;
  createUptimeMonitor(orgId: string, input: { name: string; url: string; expectStatus?: number; keyword?: string | null }, actorId: string): Promise<UptimeMonitor>;
  updateUptimeMonitor(orgId: string, id: string, patch: Partial<Pick<UptimeMonitor, 'name' | 'url' | 'expectStatus' | 'keyword' | 'enabled'>>, actorId: string): Promise<UptimeMonitor | null>;
  deleteUptimeMonitor(orgId: string, id: string, actorId: string): Promise<boolean>;
  recordUptimeResult(orgId: string, id: string, ok: boolean): Promise<UptimeMonitor | null>;

  audit(orgId: string, actorId: string, action: string, target: string, meta?: Record<string, unknown>): Promise<void>;
  listAudit(orgId: string, limit?: number): Promise<{ actorId: string; action: string; target: string; meta: unknown; at: string }[]>;
}

// ---- Events (Tinybird) ----

export interface EventRow {
  org_id: string; project_id: string; event_id: string; fingerprint: string; fp_method: string;
  type: string; level: string; ts: string; received_at: string; platform: string; environment: string;
  release: string; bundle: string; exception_type: string; message: string; user_id: string;
  screen: string; count: number; retention_days: number; payload: string;
}
export interface IssueStat { fingerprint: string; events: number; users: number; firstSeen: string; lastSeen: string }
export interface StoredEvent { eventId: string; fingerprint: string; projectId: string; ts: string; level: string; platform: string; release: string; bundle: string; userId: string; screen: string; payload: Record<string, unknown> }
export interface HistogramBucket { bucket: string; crashes: number; errors: number; users: number }
export interface BreakdownRow { value: string; events: number }
export interface ReleaseHealthRow { release: string; bundle: string; firstSeen: string; lastSeen: string; events: number; usersAffected: number; usersCrashed: number; issues: number }
export interface UptimeDay { monitorId: string; day: string; okChecks: number; checks: number; avgMs: number }
export type BreakdownDimension = 'release' | 'platform' | 'os' | 'model' | 'screen';

export interface EventQuery {
  issueStats(orgId: string, q: { projectId?: string; fingerprints?: string[]; from: string; to?: string; limit?: number }): Promise<IssueStat[]>;
  issueEvents(orgId: string, q: { projectId?: string; fingerprint?: string; eventId?: string; userId?: string; limit?: number; offset?: number }): Promise<StoredEvent[]>;
  histogram(orgId: string, q: { projectId?: string; fingerprint?: string; from: string; to?: string; bucketMinutes: number }): Promise<HistogramBucket[]>;
  // One query for many issues' sparklines; keyed by fingerprint, buckets sorted, empty buckets omitted.
  sparklines(orgId: string, q: { fingerprints: string[]; from: string; to?: string; bucketMinutes: number }): Promise<Record<string, HistogramBucket[]>>;
  breakdown(orgId: string, fingerprint: string, dimension: BreakdownDimension, from: string, projectId?: string): Promise<BreakdownRow[]>;
  releaseHealth(orgId: string, q: { projectId?: string; from: string }): Promise<ReleaseHealthRow[]>;
  uptimeSummary(orgId: string, from: string): Promise<UptimeDay[]>;
}
export interface EventAppender { append(rows: EventRow[]): Promise<void>; appendUptime(rows: { org_id: string; monitor_id: string; ts: string; ok: number; status: number; ms: number }[]): Promise<void> }

// ---- Blobs (R2) ----
export interface BlobStore {
  put(key: string, data: Uint8Array, contentType?: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}
