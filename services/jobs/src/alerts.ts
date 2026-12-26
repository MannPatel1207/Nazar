// Alert delivery over free channels: Slack, Discord, Telegram, generic webhook, email (Resend).
// Channel configs are stored encrypted (AES-GCM) and decrypted only here.

import { decryptSecret, levelRank } from '../../../packages/stores/src/index.ts';
import type { AlertChannel, AlertRule, AlertTrigger, Issue, Level, StateStore } from '../../../packages/stores/src/index.ts';

export interface AlertMessage {
  trigger: AlertTrigger;
  orgId: string;
  projectId: string;
  level: Level;
  title: string;
  lines: string[];
  url: string;
}

export interface AlertDeps {
  state: StateStore;
  encKey: string;
  fetch?: typeof fetch;
  resendApiKey?: string;
  emailFrom?: string;
  /** Sends email another way (e.g. SMTP from the web app); used instead of Resend when given. */
  sendEmail?: (m: { to: string; subject: string; text: string }) => Promise<void>;
  hmacSecret?: string; // signs generic webhooks
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

const HEADLINE: Record<AlertTrigger, string> = { new_issue: 'New issue', regression: 'Regression', uptime_down: 'Monitor down' };

export function issueAlert(trigger: 'new_issue' | 'regression', issue: Issue, dashboardUrl: string): AlertMessage {
  return {
    trigger, orgId: issue.orgId, projectId: issue.projectId, level: issue.level, title: issue.title,
    lines: [`${issue.shortId} · ${issue.level.toUpperCase()} · ${issue.platform}`, issue.culprit, `Release ${issue.lastRelease || 'unknown'}`].filter(Boolean),
    url: `${dashboardUrl.replace(/\/$/, '')}/issues/${issue.id}`
  };
}

export function ruleMatches(rule: AlertRule, msg: AlertMessage): boolean {
  if (!rule.enabled || rule.trigger !== msg.trigger) return false;
  if (rule.projectIds.length > 0 && msg.trigger !== 'uptime_down' && !rule.projectIds.includes(msg.projectId)) return false;
  return msg.trigger === 'uptime_down' || levelRank(msg.level) >= levelRank(rule.minLevel);
}

const slackEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const plain = (m: AlertMessage) => [`${HEADLINE[m.trigger]}: ${m.title}`, ...m.lines, m.url].join('\n');

async function hmacHex(secret: string, body: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(sig), (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function deliver(channel: AlertChannel, msg: AlertMessage, deps: AlertDeps): Promise<void> {
  const f = deps.fetch ?? fetch;
  const cfg = JSON.parse(await decryptSecret(deps.encKey, channel.configEnc)) as Record<string, string>;
  const post = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
    if (!/^https:\/\//.test(url)) throw new Error('alert URL must be https');
    const text = JSON.stringify(body);
    const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: text, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`${channel.kind} ${res.status}`);
  };
  switch (channel.kind) {
    case 'slack':
      return post(cfg.webhookUrl, { text: `*${HEADLINE[msg.trigger]}:* ${slackEscape(msg.title)}\n${msg.lines.map(slackEscape).join('\n')}\n<${msg.url}|Open in Nazar>` });
    case 'discord':
      return post(cfg.webhookUrl, { content: plain(msg).slice(0, 1900), allowed_mentions: { parse: [] } });
    case 'telegram':
      if (!/^\d+:[A-Za-z0-9_-]+$/.test(cfg.botToken ?? '')) throw new Error('bad telegram bot token');
      return post(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, { chat_id: cfg.chatId, text: plain(msg), disable_web_page_preview: true });
    case 'webhook': {
      const body = { type: msg.trigger, ...msg };
      const sig = deps.hmacSecret ? await hmacHex(deps.hmacSecret, JSON.stringify(body)) : '';
      return post(cfg.url, body, sig ? { 'x-nazar-signature': `sha256=${sig}` } : {});
    }
    case 'email': {
      const subject = `[Nazar] ${HEADLINE[msg.trigger]}: ${msg.title}`.replace(/[\r\n]+/g, ' ').slice(0, 200);
      if (deps.sendEmail) return deps.sendEmail({ to: cfg.to, subject, text: plain(msg) });
      if (!deps.resendApiKey) throw new Error('email not configured');
      return post('https://api.resend.com/emails', {
        from: deps.emailFrom ?? 'Nazar <alerts@nazar.dev>', to: [cfg.to], subject, text: plain(msg)
      }, { authorization: `Bearer ${deps.resendApiKey}` });
    }
  }
}

// Sends to every channel of every matching rule, once per channel. Failures are logged, never thrown:
// one broken webhook must not block the others.
export async function dispatch(msg: AlertMessage, deps: AlertDeps): Promise<{ sent: number; failed: number }> {
  const [rules, channels] = await Promise.all([deps.state.listAlertRules(msg.orgId), deps.state.listAlertChannels(msg.orgId)]);
  const ids = new Set(rules.filter((r) => ruleMatches(r, msg)).flatMap((r) => r.channelIds));
  let sent = 0;
  let failed = 0;
  for (const ch of channels.filter((c) => ids.has(c.id))) {
    try { await deliver(ch, msg, deps); sent++; }
    catch (e) { failed++; deps.log?.('alert delivery failed', { channel: ch.id, kind: ch.kind, error: String(e) }); }
  }
  return { sent, failed };
}
