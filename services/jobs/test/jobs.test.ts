import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore } from '../../../packages/stores/test/helpers.ts';
import { MemoryEvents, encryptSecret } from '../../../packages/stores/src/index.ts';
import { handleIssueSeen, dispatch, deliver, runUptimeChecks, ruleMatches, issueAlert } from '../src/index.ts';
import { internal } from '../src/worker.ts';
import type { IssueSeenJob } from '../../ingest-worker/src/handler.ts';
import type { UptimeMonitor } from '../../../packages/stores/src/index.ts';

const ENC = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));

function fakeFetch() {
  const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body ?? ''), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response('ok', { status: 200 });
  }) as typeof fetch;
  return { f, calls };
}

async function setup() {
  const { store } = await freshStore();
  const { project } = await store.createProject('org_a', { name: 'Customer app', platform: 'react-native' }, 'u1');
  const slack = await store.createAlertChannel('org_a', { kind: 'slack', name: '#oncall', configEnc: await encryptSecret(ENC, JSON.stringify({ webhookUrl: 'https://hooks.slack.example/T/B/x' })) }, 'u1');
  const tg = await store.createAlertChannel('org_a', { kind: 'telegram', name: 'TG', configEnc: await encryptSecret(ENC, JSON.stringify({ botToken: '123:abc_DEF', chatId: '-100' })) }, 'u1');
  await store.createAlertRule('org_a', { name: 'New errors', trigger: 'new_issue', minLevel: 'error', projectIds: [], channelIds: [slack.id], enabled: true }, 'u1');
  await store.createAlertRule('org_a', { name: 'Regressions', trigger: 'regression', minLevel: 'warning', projectIds: [project.id], channelIds: [slack.id, tg.id], enabled: true }, 'u1');
  return { store, project };
}

const job = (projectId: string, over: Partial<IssueSeenJob> = {}): IssueSeenJob => ({
  type: 'issue.seen', orgId: 'org_a', projectId, fingerprint: 'fp_checkout', eventId: '0b6f7a52-3a0e-4d39-9b2f-1c1d2e3f4a5b',
  release: '1.4.2', bundle: '0193', title: "TypeError: Cannot read property 'items' of undefined", culprit: 'onPlaceOrder in app:///index.android.bundle',
  level: 'fatal', platform: 'react-native', itemType: 'error', ts: '2026-12-20T10:00:00Z', ...over
});

test('new issue: created, indexed open, alert sent with escaped text', async () => {
  const { store, project } = await setup();
  const { f, calls } = fakeFetch();
  const index = new Map<string, string>();
  const res = await handleIssueSeen(job(project.id, { title: 'Error: <script>alert(1)</script> & co' }), {
    state: store, encKey: ENC, fetch: f, dashboardUrl: 'https://app.example', index: { set: async (p, fp, s) => { index.set(`${p}:${fp}`, s); } }
  });
  assert.equal(res.outcome, 'created');
  assert.equal(index.get(`${project.id}:fp_checkout`), 'open');
  assert.equal(calls.length, 1, 'only the new_issue rule matches');
  const body = JSON.parse(calls[0].body);
  assert.match(body.text, /&lt;script&gt;/);
  assert.match(body.text, new RegExp(`https://app.example/issues/${res.issue.id}`));
});

test('existing open issue: no alert; regression: alert to both channels; ignored: index says ignored', async () => {
  const { store, project } = await setup();
  const { f, calls } = fakeFetch();
  const index = new Map<string, string>();
  const deps = { state: store, encKey: ENC, fetch: f, dashboardUrl: 'https://app.example', index: { set: async (p: string, fp: string, s: string) => { index.set(`${p}:${fp}`, s); } } };
  const { issue } = await handleIssueSeen(job(project.id), deps);
  calls.length = 0;
  assert.equal((await handleIssueSeen(job(project.id), deps)).outcome, 'existing');
  assert.equal(calls.length, 0);

  await store.updateIssue('org_a', issue.id, { status: 'resolved' }, 'u1');
  const later = new Date(Date.now() + 60_000).toISOString();
  const reg = await handleIssueSeen(job(project.id, { ts: later }), deps);
  assert.equal(reg.outcome, 'regressed');
  assert.equal(calls.length, 2);
  assert.ok(calls.some((c) => c.url.startsWith('https://api.telegram.org/bot123:abc_DEF/sendMessage')));

  await store.updateIssue('org_a', issue.id, { status: 'ignored' }, 'u1');
  await handleIssueSeen(job(project.id, { ts: later }), deps);
  assert.equal(index.get(`${project.id}:fp_checkout`), 'ignored');
});

test('triage hook runs only when the org enabled AI', async () => {
  const { store, project } = await setup();
  const { f } = fakeFetch();
  const triaged: string[] = [];
  const deps = { state: store, encKey: ENC, fetch: f, dashboardUrl: 'https://x', index: { set: async () => {} }, onTriage: async (i: { id: string }) => { triaged.push(i.id); } };
  await handleIssueSeen(job(project.id, { fingerprint: 'a' }), deps);
  assert.equal(triaged.length, 0);
  await store.updateOrgSettings('org_a', { aiEnabled: true }, 'u1');
  await handleIssueSeen(job(project.id, { fingerprint: 'b' }), deps);
  assert.equal(triaged.length, 1);
});

test('one failing channel does not block the others', async () => {
  const { store, project } = await setup();
  let n = 0;
  const f = (async () => (++n === 1 ? new Response('no', { status: 500 }) : new Response('ok'))) as typeof fetch;
  const { issue } = await store.issueSeen({ ...job(project.id), type: 'error' });
  const r = await dispatch(issueAlert('regression', issue, 'https://x'), { state: store, encKey: ENC, fetch: f });
  assert.deepEqual(r, { sent: 1, failed: 1 });
});

test('rule matching by level and project', () => {
  const base = { id: 'r', orgId: 'o', name: 'r', trigger: 'new_issue' as const, minLevel: 'error' as const, projectIds: [], channelIds: [], enabled: true };
  const msg = { trigger: 'new_issue' as const, orgId: 'o', projectId: 'p1', level: 'warning' as const, title: 't', lines: [], url: 'u' };
  assert.equal(ruleMatches(base, msg), false);
  assert.equal(ruleMatches(base, { ...msg, level: 'fatal' }), true);
  assert.equal(ruleMatches({ ...base, projectIds: ['p2'] }, { ...msg, level: 'fatal' }), false);
  assert.equal(ruleMatches({ ...base, enabled: false }, { ...msg, level: 'fatal' }), false);
});

test('uptime: down after two failures, recovered alert, rows appended', async () => {
  const { store } = await setup();
  const ch = (await store.listAlertChannels('org_a'))[0];
  await store.createAlertRule('org_a', { name: 'Uptime', trigger: 'uptime_down', minLevel: 'error', projectIds: [], channelIds: [ch.id], enabled: true }, 'u1');
  await store.createUptimeMonitor('org_a', { name: 'API', url: 'https://api.example/health', keyword: 'ok' }, 'u1');
  const events = new MemoryEvents();
  let up = false;
  const posted: string[] = [];
  const f = (async (url: string | URL) => {
    if (String(url).startsWith('https://api.example')) return up ? new Response('status ok') : new Response('down', { status: 503 });
    posted.push(String(url));
    return new Response('ok');
  }) as typeof fetch;
  const deps = { state: store, events, encKey: ENC, fetch: f, dashboardUrl: 'https://x' };
  assert.deepEqual(await runUptimeChecks(deps), { checked: 1, alerts: 0 });
  assert.deepEqual(await runUptimeChecks(deps), { checked: 1, alerts: 1 });
  assert.deepEqual(await runUptimeChecks(deps), { checked: 1, alerts: 0 }, 'no repeat alert while still down');
  up = true;
  assert.deepEqual(await runUptimeChecks(deps), { checked: 1, alerts: 1 }, 'recovery alert');
  assert.equal(events.uptime.length, 4);
  assert.equal(posted.length, 2);
  const [m] = (await store.listUptimeMonitors('org_a')) as UptimeMonitor[];
  assert.equal(m.lastStatus, 'up');
});

test('internal endpoints require the shared secret and validate input', async () => {
  const kv = new Map<string, string>();
  const KV = { put: async (k: string, v: string) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); }, get: async () => null };
  const env = { INTERNAL_SECRET: 's3cret-value', KEYS: KV, ISSUES: KV } as never;
  const call = (path: string, body: unknown, auth = 'Bearer s3cret-value') =>
    internal(new Request('https://jobs.example' + path, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, async () => { throw new Error('no db in this test'); });
  assert.equal((await call('/internal/issue-status', { projectId: 'p', fingerprint: 'f', status: 'open' }, 'Bearer wrong')).status, 401);
  assert.equal((await call('/internal/issue-status', { projectId: 'p', fingerprint: 'f', status: 'evil' })).status, 400);
  assert.equal((await call('/internal/issue-status', { projectId: 'p', fingerprint: 'f', status: 'resolved' })).status, 200);
  assert.equal(kv.get('fp:p:f'), 'resolved');
  assert.equal((await call('/internal/nope', {})).status, 404);
});

test('email alerts use the injected sender (SMTP) instead of Resend, with a one-line subject', async () => {
  const { store } = await freshStore();
  const key = Buffer.alloc(32, 7).toString('base64');
  const channel = await store.createAlertChannel('org_a', { kind: 'email', name: 'ops', configEnc: await encryptSecret(key, JSON.stringify({ to: 'ops@example.com' })) }, 'u1');
  const sent: { to: string; subject: string; text: string }[] = [];
  let fetched = 0;
  await deliver(channel, { trigger: 'new_issue', orgId: 'org_a', projectId: 'p', level: 'error', title: 'Boom\r\nBcc: evil@example.com', lines: ['line 1'], url: 'https://nazar.example/issues/1' },
    { state: store, encKey: key, sendEmail: async (m) => { sent.push(m); }, fetch: (async () => { fetched++; return new Response('{}'); }) as typeof fetch });
  assert.equal(fetched, 0, 'Resend not called');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'ops@example.com');
  assert.ok(!/[\r\n]/.test(sent[0].subject), 'subject is one line');
  assert.match(sent[0].subject, /^\[Nazar\] New issue: Boom Bcc/);
});
