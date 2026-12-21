import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore } from './helpers.ts';
import { pgliteSql, shouldRegress, compareVersions, encryptSecret, decryptSecret, sha256Hex } from '../src/index.ts';
import type { Issue } from '../src/index.ts';

const seen = (over: Partial<Parameters<Awaited<ReturnType<typeof freshStore>>['store']['issueSeen']>[0]> = {}) => ({
  orgId: 'org_a', projectId: '', fingerprint: 'fp1', type: 'error', title: "TypeError: Cannot read property 'items' of undefined",
  culprit: 'onPlaceOrder in CheckoutScreen.tsx', level: 'error' as const, platform: 'react-native', release: '1.4.2', ts: '2026-12-20T10:00:00Z', ...over
});

test('projects and keys; key lookup works across orgs (privileged function)', async () => {
  const { store } = await freshStore();
  const { project, key } = await store.createProject('org_a', { name: 'Customer app', platform: 'react-native' }, 'u1');
  assert.match(project.id, /^p_/);
  assert.match(key.publicKey, /^nz_pub_/);
  const found = await store.lookupKey(key.publicKey);
  assert.equal(found?.projectId, project.id);
  assert.equal(found?.orgId, 'org_a');
  assert.equal(await store.lookupKey('nz_pub_nope'), null);
  assert.deepEqual((await store.listProjects('org_b')), []);
});

test('row-level security hides other orgs even if a query forgets the org filter', async () => {
  const { db, store } = await freshStore();
  await store.createProject('org_a', { name: 'A', platform: 'web' }, 'u1');
  await store.createProject('org_b', { name: 'B', platform: 'web' }, 'u2');
  const sql = pgliteSql(db, 'nazar_app');
  const [rows] = await sql.run('org_a', [{ text: 'select name from projects' }]);
  assert.deepEqual(rows.map((r) => r.name), ['A']);
  const [none] = await sql.run(null, [{ text: 'select name from projects' }]);
  assert.equal(none.length, 0, 'no org set → nothing visible');
  await assert.rejects(sql.run('org_a', [{ text: `insert into projects (id, org_id, name) values ('p_x', 'org_b', 'sneaky')` }]), /row-level security/);
});

test('audit log is append-only', async () => {
  const { db, store } = await freshStore();
  await store.createProject('org_a', { name: 'A', platform: 'web' }, 'u1');
  const log = await store.listAudit('org_a');
  assert.equal(log[0].action, 'project.create');
  await assert.rejects(db.query(`delete from audit_log`), /append-only/);
});

test('issueSeen: create, existing, severity escalation, short id', async () => {
  const { store } = await freshStore();
  const { project } = await store.createProject('org_a', { name: 'Customer app', platform: 'react-native' }, 'u1');
  const a = await store.issueSeen(seen({ projectId: project.id }));
  assert.equal(a.outcome, 'created');
  assert.match(a.issue.shortId, /^CUST-[0-9A-F]{4}$/);
  const b = await store.issueSeen(seen({ projectId: project.id, level: 'fatal', ts: '2026-12-20T11:00:00Z', release: '1.4.3' }));
  assert.equal(b.outcome, 'existing');
  assert.equal(b.issue.id, a.issue.id);
  assert.equal(b.issue.level, 'fatal');
  assert.equal(b.issue.lastRelease, '1.4.3');
  assert.equal(b.issue.firstRelease, '1.4.2');
  const c = await store.issueSeen(seen({ projectId: project.id, level: 'warning', ts: '2026-12-20T09:00:00Z', release: '1.4.0' }));
  assert.equal(c.issue.level, 'fatal', 'severity never drops');
  assert.equal(c.issue.lastRelease, '1.4.3', 'older event does not move last release back');
  await assert.rejects(store.issueSeen(seen({ projectId: project.id, orgId: 'org_b' })), /project not found/);
});

test('issueSeen: regression after resolve, ignored stays ignored', async () => {
  const { store } = await freshStore();
  const { project } = await store.createProject('org_a', { name: 'App', platform: 'web' }, 'u1');
  const { issue } = await store.issueSeen(seen({ projectId: project.id }));
  const resolved = await store.updateIssue('org_a', issue.id, { status: 'resolved', resolvedInRelease: '1.5.0' }, 'u1');
  assert.equal(resolved?.status, 'resolved');
  assert.equal(resolved?.resolvedInRelease, '1.5.0');
  const later = new Date(Date.now() + 60_000).toISOString();
  const old = await store.issueSeen(seen({ projectId: project.id, release: '1.4.9', ts: later }));
  assert.equal(old.outcome, 'existing', 'old app version still crashing is expected');
  const reg = await store.issueSeen(seen({ projectId: project.id, release: '1.5.0', ts: later }));
  assert.equal(reg.outcome, 'regressed');
  assert.equal(reg.issue.status, 'unresolved');
  assert.ok(reg.issue.regressedAt);

  await store.updateIssue('org_a', issue.id, { status: 'ignored' }, 'u1');
  assert.equal((await store.issueSeen(seen({ projectId: project.id, ts: later }))).outcome, 'ignored');
  assert.equal(await store.updateIssue('org_b', issue.id, { status: 'resolved' }, 'x'), null, 'other org cannot touch it');
});

test('listIssues filters and search are parameterised', async () => {
  const { store } = await freshStore();
  const { project } = await store.createProject('org_a', { name: 'App', platform: 'web' }, 'u1');
  await store.issueSeen(seen({ projectId: project.id, fingerprint: 'f1', title: 'TypeError: boom', level: 'fatal' }));
  await store.issueSeen(seen({ projectId: project.id, fingerprint: 'f2', title: 'Slow upload', level: 'warning', release: '2.0.0' }));
  assert.equal((await store.listIssues('org_a', {})).length, 2);
  assert.equal((await store.listIssues('org_a', { minLevel: 'error' })).length, 1);
  assert.equal((await store.listIssues('org_a', { q: 'upload' })).length, 1);
  assert.equal((await store.listIssues('org_a', { release: '2.0.0' })).length, 1);
  assert.equal((await store.listIssues('org_a', { q: "'; drop table issues; --" })).length, 0);
  assert.equal((await store.listIssues('org_a', { q: '%' })).length, 0, 'wildcards are escaped');
  assert.equal((await store.getIssuesByFingerprint('org_a', ['f2']))[0].title, 'Slow upload');
  assert.equal((await store.listIssues('org_b', {})).length, 0);
});

test('API tokens: hashed at rest, lookup, revoke', async () => {
  const { db, store } = await freshStore();
  const { token, record } = await store.createApiToken('org_a', 'u1', 'CI', ['debug-files:write']);
  assert.match(token, /^nz_tok_/);
  const raw = await db.query('select token_hash from api_tokens');
  assert.notEqual((raw.rows[0] as { token_hash: string }).token_hash, token);
  const auth = await store.lookupToken(await sha256Hex(token));
  assert.deepEqual(auth?.scopes, ['debug-files:write']);
  assert.equal(await store.revokeApiToken('org_a', record.id, 'u1'), true);
  assert.equal(await store.lookupToken(await sha256Hex(token)), null);
});

test('org settings: AI off by default, spend accumulates', async () => {
  const { store } = await freshStore();
  const s = await store.getOrgSettings('org_a');
  assert.equal(s.aiEnabled, false);
  assert.equal((await store.updateOrgSettings('org_a', { aiEnabled: true }, 'u1')).aiEnabled, true);
  await store.addAiSpend('org_a', 4.1);
  assert.equal((await store.addAiSpend('org_a', 1.9)).aiSpendInrMonth, 6);
});

test('alerts, MCP connections, traces, debug files, uptime', async () => {
  const { store } = await freshStore();
  const { project } = await store.createProject('org_a', { name: 'App', platform: 'web' }, 'u1');
  const ch = await store.createAlertChannel('org_a', { kind: 'slack', name: '#oncall', configEnc: 'v1.x.y' }, 'u1');
  const rule = await store.createAlertRule('org_a', { name: 'New fatal', trigger: 'new_issue', minLevel: 'fatal', projectIds: [], channelIds: [ch.id], enabled: true }, 'u1');
  assert.deepEqual(rule.channelIds, [ch.id]);
  await assert.rejects(store.createMcpConnection('org_a', { userId: 'u1', name: 'x', url: 'http://insecure', tokenEnc: null, allowedTools: [], enabled: true }, 'u1'), /https/);
  const conn = await store.createMcpConnection('org_a', { userId: 'u1', name: 'GitHub', url: 'https://mcp.example/github', tokenEnc: null, allowedTools: [], enabled: true }, 'u1');
  assert.equal((await store.listMcpConnections('org_a', 'u1'))[0].id, conn.id);
  const t = await store.insertTrace({ orgId: 'org_a', userId: 'u1', kind: 'ask', question: 'why?', answer: 'because [1]', steps: [{ tool: 'search_issues', server: 'nazar', input: {}, output: '1 issue', ms: 12 }], citations: [{ n: 1, label: 'Issue', source: 'nazar', ref: 'x' }], model: 'claude-opus-5-5', inputTokens: 10, outputTokens: 5, costInr: 0.2 });
  assert.equal((await store.getTrace('org_a', t.id))?.steps[0].tool, 'search_issues');
  assert.equal(await store.getTrace('org_b', t.id), null);
  await store.addDebugFile('org_a', { projectId: project.id, release: '0193', name: 'index.android.bundle.map', blobKey: 'k1', sizeBytes: 10 });
  await store.addDebugFile('org_a', { projectId: project.id, release: '0193', name: 'index.android.bundle.map', blobKey: 'k2', sizeBytes: 20 });
  const files = await store.findDebugFiles('org_a', project.id, '0193');
  assert.equal(files.length, 1);
  assert.equal(files[0].blobKey, 'k2');
  const m = await store.createUptimeMonitor('org_a', { name: 'API', url: 'https://api.example' }, 'u1');
  assert.equal((await store.listAllUptimeMonitors()).length, 1);
  assert.equal((await store.recordUptimeResult('org_a', m.id, false))?.lastStatus, 'unknown');
  assert.equal((await store.recordUptimeResult('org_a', m.id, false))?.lastStatus, 'down', 'two failures in a row');
  assert.equal((await store.recordUptimeResult('org_a', m.id, true))?.lastStatus, 'up');
});

test('pure helpers', async () => {
  assert.equal(compareVersions('1.10.0', '1.9.3'), 1);
  assert.equal(compareVersions('1.4', '1.4.0'), 0);
  const issue = { resolvedAt: '2026-12-20T10:00:00Z', resolvedInRelease: null } as Issue;
  assert.equal(shouldRegress(issue, '1.0', '2026-12-20T09:00:00Z'), false);
  assert.equal(shouldRegress(issue, '1.0', '2026-12-20T11:00:00Z'), true);
  const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  const enc = await encryptSecret(key, 'https://hooks.slack.com/services/T/B/x');
  assert.notEqual(enc, 'https://hooks.slack.com/services/T/B/x');
  assert.equal(await decryptSecret(key, enc), 'https://hooks.slack.com/services/T/B/x');
});

test('key rotation copies settings; other orgs cannot add keys', async () => {
  const { store } = await freshStore();
  const { project, key } = await store.createProject('org_a', { name: 'Web', platform: 'web' }, 'u1');
  await store.updateKey('org_a', key.publicKey, { allowedOrigins: ['https://shop.example'], retentionDays: 90 }, 'u1');
  const k2 = await store.createKey('org_a', project.id, 'u1');
  assert.notEqual(k2.publicKey, key.publicKey);
  assert.deepEqual(k2.allowedOrigins, ['https://shop.example']);
  assert.equal(k2.retentionDays, 90);
  assert.equal((await store.listKeys('org_a', project.id)).length, 2);
  await assert.rejects(store.createKey('org_b', project.id, 'u2'), /project not found/);
  assert.equal((await store.listAudit('org_a'))[0].action, 'key.create');
});

test('alert rules and channels: update, delete, scrub deleted channel from rules, org-scoped', async () => {
  const { store } = await freshStore();
  const ch1 = await store.createAlertChannel('org_a', { kind: 'slack', name: 'ops', configEnc: 'v1.a.b' }, 'u1');
  const ch2 = await store.createAlertChannel('org_a', { kind: 'email', name: 'mail', configEnc: 'v1.c.d' }, 'u1');
  const rule = await store.createAlertRule('org_a', { name: 'new', trigger: 'new_issue', minLevel: 'error', projectIds: [], channelIds: [ch1.id, ch2.id], enabled: true }, 'u1');

  assert.equal(await store.updateAlertRule('org_b', rule.id, { enabled: false }, 'u2'), null, 'other org');
  const upd = await store.updateAlertRule('org_a', rule.id, { enabled: false, minLevel: 'fatal' }, 'u1');
  assert.equal(upd?.enabled, false);
  assert.equal(upd?.minLevel, 'fatal');
  assert.equal(upd?.name, 'new', 'untouched fields kept');

  const renamed = await store.updateAlertChannel('org_a', ch1.id, { name: 'ops-alerts' }, 'u1');
  assert.equal(renamed?.name, 'ops-alerts');
  assert.equal(renamed?.configEnc, 'v1.a.b');

  assert.equal(await store.deleteAlertChannel('org_b', ch1.id, 'u2'), false);
  assert.equal(await store.deleteAlertChannel('org_a', ch1.id, 'u1'), true);
  const [r] = await store.listAlertRules('org_a');
  assert.deepEqual(r.channelIds, [ch2.id]);
  assert.equal(await store.deleteAlertRule('org_a', rule.id, 'u1'), true);
  assert.equal((await store.listAlertRules('org_a')).length, 0);
  assert.equal(await store.deleteAlertRule('org_a', 'not-a-uuid', 'u1'), false);
});

test('uptime monitors: update resets state on URL change, https only, delete', async () => {
  const { store } = await freshStore();
  const m = await store.createUptimeMonitor('org_a', { name: 'api', url: 'https://api.example/health' }, 'u1');
  await store.recordUptimeResult('org_a', m.id, false);
  await store.recordUptimeResult('org_a', m.id, false);
  const kept = await store.updateUptimeMonitor('org_a', m.id, { name: 'API' }, 'u1');
  assert.equal(kept?.lastStatus, 'down');
  const moved = await store.updateUptimeMonitor('org_a', m.id, { url: 'https://api.example/v2/health', keyword: 'ok' }, 'u1');
  assert.equal(moved?.lastStatus, 'unknown');
  assert.equal(moved?.failStreak, 0);
  assert.equal(moved?.keyword, 'ok');
  const cleared = await store.updateUptimeMonitor('org_a', m.id, { keyword: null }, 'u1');
  assert.equal(cleared?.keyword, null);
  await assert.rejects(store.updateUptimeMonitor('org_a', m.id, { url: 'http://insecure.example' }, 'u1'), /https/);
  assert.equal(await store.updateUptimeMonitor('org_b', m.id, { enabled: false }, 'u2'), null);
  assert.equal(await store.deleteUptimeMonitor('org_b', m.id, 'u2'), false);
  assert.equal(await store.deleteUptimeMonitor('org_a', m.id, 'u1'), true);
});
