// Browser-safe views of rows that hold secrets. Encrypted fields never leave the server.
import type { AlertChannel, ApiTokenRecord, McpConnection } from '../../../../../packages/stores/src/index.ts';
import { getDeps } from './deps.ts';
import { hintOf } from './secrets.ts';

export interface ChannelView { id: string; kind: string; name: string; hint: string }
export interface ConnectionView { id: string; name: string; url: string; tokenHint: string; allowedTools: string[]; enabled: boolean; userId: string }
export type TokenView = ApiTokenRecord;

const SECRET_FIELD: Record<string, string> = { slack: 'webhookUrl', discord: 'webhookUrl', webhook: 'url', telegram: 'botToken', email: 'to' };

export async function channelViews(orgId: string): Promise<ChannelView[]> {
  const { state } = await getDeps();
  const rows: AlertChannel[] = await state.listAlertChannels(orgId);
  return Promise.all(rows.map(async (c) => ({
    id: c.id, kind: c.kind, name: c.name,
    hint: await hintOf(c.configEnc, (plain) => { try { return String((JSON.parse(plain) as Record<string, unknown>)[SECRET_FIELD[c.kind]] ?? ''); } catch { return ''; } })
  })));
}

export async function connectionViews(orgId: string): Promise<ConnectionView[]> {
  const { state } = await getDeps();
  const rows: McpConnection[] = await state.listMcpConnections(orgId);
  return Promise.all(rows.map(async (c) => ({
    id: c.id, name: c.name, url: c.url, tokenHint: await hintOf(c.tokenEnc), allowedTools: c.allowedTools, enabled: c.enabled, userId: c.userId
  })));
}

export async function tokenViews(orgId: string): Promise<TokenView[]> {
  const { state } = await getDeps();
  return state.listApiTokens(orgId);
}
