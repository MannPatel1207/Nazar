// Input validation for every route that takes a body or query string.
import { z } from 'zod';
import { ALL_SCOPES } from '../../../../../packages/stores/src/index.ts';

export const httpsUrl = z.string().trim().max(2048).url().refine((u) => u.startsWith('https://'), 'must start with https://');
const level = z.enum(['fatal', 'error', 'warning', 'info']);

export const issueAction = z.enum(['resolve', 'resolve_next', 'ignore', 'unresolve']);
export const uuid = z.string().regex(/^[0-9a-f-]{36}$/i, 'invalid id');

export const issuePatch = z.object({
  action: issueAction.optional(),
  assigneeId: z.string().min(1).max(64).nullable().optional()
}).refine((v) => v.action !== undefined || v.assigneeId !== undefined, 'nothing to change');

export const bulkIssues = z.object({
  ids: z.array(uuid).min(1).max(100),
  action: issueAction.optional(),
  assigneeId: z.string().min(1).max(64).nullable().optional()
}).refine((v) => v.action !== undefined || v.assigneeId !== undefined, 'nothing to change');

export const issueListQuery = z.object({
  tab: z.enum(['unresolved', 'new', 'regressed', 'resolved', 'ignored']).default('unresolved'),
  project: z.string().max(64).optional(),
  level: level.optional(),
  release: z.string().max(64).optional(),
  q: z.string().max(200).optional(),
  before: z.string().max(40).optional(),
  assignee: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
});

export const PLATFORMS = ['react-native', 'android', 'ios', 'web', 'nextjs', 'node', 'flutter', 'other'] as const;
export const createProject = z.object({
  name: z.string().trim().min(1).max(80),
  platform: z.enum(PLATFORMS).default('other')
});

const origin = z.string().trim().max(256).regex(/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/, 'origin like https://shop.example.com');
const bundleId = z.string().trim().max(128).regex(/^[A-Za-z0-9._-]+$/, 'bundle id like com.example.app');
export const keyPatch = z.object({
  publicKey: z.string().regex(/^nz_pub_[A-Za-z0-9_-]{8,64}$/),
  active: z.boolean().optional(),
  allowedOrigins: z.array(origin).max(50).optional(),
  allowedBundleIds: z.array(bundleId).max(50).optional(),
  retentionDays: z.number().int().min(1).max(400).optional()
});

export const settingsPatch = z.object({
  aiEnabled: z.boolean().optional(),
  aiMonthlyCapInr: z.number().int().min(0).max(1_000_000).optional()
});

export const alertChannel = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('slack'), name: z.string().trim().min(1).max(80), webhookUrl: httpsUrl }),
  z.object({ kind: z.literal('discord'), name: z.string().trim().min(1).max(80), webhookUrl: httpsUrl }),
  z.object({ kind: z.literal('webhook'), name: z.string().trim().min(1).max(80), url: httpsUrl }),
  z.object({ kind: z.literal('telegram'), name: z.string().trim().min(1).max(80), botToken: z.string().regex(/^\d+:[A-Za-z0-9_-]+$/, 'bot token like 123456:ABC…'), chatId: z.string().trim().regex(/^-?\d{1,20}$|^@[A-Za-z0-9_]{4,64}$/, 'numeric chat id or @channel') }),
  z.object({ kind: z.literal('email'), name: z.string().trim().min(1).max(80), to: z.string().trim().email().max(254) })
]);

export const alertRule = z.object({
  name: z.string().trim().min(1).max(80),
  trigger: z.enum(['new_issue', 'regression', 'uptime_down']),
  minLevel: level.default('error'),
  projectIds: z.array(z.string().max(64)).max(50).default([]),
  channelIds: z.array(uuid).min(1).max(20),
  enabled: z.boolean().default(true)
});

export const uptimeMonitor = z.object({
  name: z.string().trim().min(1).max(80),
  url: httpsUrl,
  expectStatus: z.number().int().min(100).max(599).default(200),
  keyword: z.string().trim().max(200).optional().nullable()
});

// Patch schemas list every field as optional with no defaults, so a missing field never overwrites.
export const alertRulePatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  trigger: z.enum(['new_issue', 'regression', 'uptime_down']).optional(),
  minLevel: level.optional(),
  projectIds: z.array(z.string().max(64)).max(50).optional(),
  channelIds: z.array(uuid).min(1).max(20).optional(),
  enabled: z.boolean().optional()
}).strict();

export const uptimeMonitorPatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  url: httpsUrl.optional(),
  expectStatus: z.number().int().min(100).max(599).optional(),
  keyword: z.string().trim().max(200).nullable().optional(),
  enabled: z.boolean().optional()
}).strict();

// Rename only, or replace the whole config (kind must stay the same).
export const alertChannelPatch = z.union([alertChannel, z.object({ name: z.string().trim().min(1).max(80) }).strict()]);

export const apiToken = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(ALL_SCOPES as [string, ...string[]])).min(1).max(ALL_SCOPES.length),
  expiresInDays: z.number().int().min(1).max(730).nullable().default(90)
});

const toolName = z.string().trim().regex(/^[A-Za-z0-9_.-]{1,64}$/, 'tool names: letters, digits, _ . -');
export const mcpConnection = z.object({
  name: z.string().trim().min(1).max(80),
  url: httpsUrl,
  token: z.string().max(4096).optional().nullable(),
  allowedTools: z.array(toolName).max(100).default([])
});

export const askBody = z.object({
  question: z.string().trim().min(1).max(2000),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8000) })).max(20).default([])
});

export const invite = z.object({ email: z.string().trim().email().max(254), role: z.enum(['member', 'admin']) });
export const memberRole = z.object({ role: z.enum(['member', 'admin', 'owner']) });
