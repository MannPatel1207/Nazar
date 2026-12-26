// API security and behaviour tests, local mode (PGlite + real Better Auth + real ingest handler).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE, INTERNAL, params, req, setupEnv, signIn, teardown, userWithOrg } from './helpers.ts';

setupEnv();

const issues = await import('../src/app/api/issues/route.ts');
const issue = await import('../src/app/api/issues/[id]/route.ts');
const bulk = await import('../src/app/api/issues/bulk/route.ts');
const projects = await import('../src/app/api/projects/route.ts');
const settings = await import('../src/app/api/settings/route.ts');
const tokens = await import('../src/app/api/tokens/route.ts');
const channels = await import('../src/app/api/alerts/channels/route.ts');
const debugFiles = await import('../src/app/api/debug-files/route.ts');
const internalKey = await import('../src/app/api/internal/key/route.ts');
const internalTriage = await import('../src/app/api/internal/triage/route.ts');
const ingest = await import('../src/app/api/[projectId]/events/route.ts');
const ask = await import('../src/app/api/ask/route.ts');
const cronUptime = await import('../src/app/api/cron/uptime/route.ts');
const cronDaily = await import('../src/app/api/cron/daily/route.ts');
const health = await import('../src/app/api/health/route.ts');
const { getDeps } = await import('../src/lib/server/deps.ts');
const { getAuth } = await import('../src/lib/server/auth.ts');

type J = Record<string, any>;
const body = async (r: Response) => (await r.json()) as J;

function envelope(type = 'TypeError', value = "Cannot read property 'items' of undefined") {
  const ts = new Date().toISOString();
  return {
    v: 1, sdk: { name: 'nazar.test', version: '1.0.0' }, sentAt: ts,
    items: [{
      type: 'error', id: crypto.randomUUID(), ts, level: 'fatal', platform: 'react-native', release: { version: '1.4.2', bundle: '0193' },
      exception: { type, value, frames: [{ fn: 'onPlaceOrder', file: 'app:///index.android.bundle', line: 1, col: 483920, inApp: true }] },
      user: { id: 'u_1' }, breadcrumbs: [{ t: ts, k: 'tap', m: 'Place order' }]
    }]
  };
}

async function sendEvent(projectId: string, key: string, env = envelope()) {
  return ingest.POST(new Request(`${BASE}/api/${projectId}/events`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-key': key }, body: JSON.stringify(env)
  }));
}

let A: { cookie: string; orgId: string };
let B: { cookie: string; orgId: string };
let member: string; // cookie of a plain member of org A
let projA: { id: string; key: string };
let projB: { id: string; key: string };
let issueA = '';
let issueB = '';

beforeAll(async () => {
  A = await userWithOrg('alice@a.example', 'Org A');
  B = await userWithOrg('bob@b.example', 'Org B');

  const pa = await body(await projects.POST(req('POST', '/api/projects', { cookie: A.cookie, body: { name: 'Customer app', platform: 'react-native' } }), params({})));
  const pb = await body(await projects.POST(req('POST', '/api/projects', { cookie: B.cookie, body: { name: 'Other app', platform: 'android' } }), params({})));
  projA = { id: pa.project.id, key: pa.key.publicKey };
  projB = { id: pb.project.id, key: pb.key.publicKey };

  expect((await sendEvent(projA.id, projA.key)).status).toBe(202);
  expect((await sendEvent(projB.id, projB.key, envelope('RangeError', 'Invalid array length'))).status).toBe(202);
  const { state } = await getDeps();
  issueA = (await state.listIssues(A.orgId, {}))[0].id;
  issueB = (await state.listIssues(B.orgId, {}))[0].id;

  // Invite a plain member into org A and accept as them.
  const auth = await getAuth();
  const inv = await auth.api.createInvitation({ body: { email: 'mia@a.example', role: 'member', organizationId: A.orgId }, headers: new Headers({ cookie: A.cookie }) });
  member = await signIn('mia@a.example');
  await auth.api.acceptInvitation({ body: { invitationId: inv.id }, headers: new Headers({ cookie: member }) });
  await auth.api.setActiveOrganization({ body: { organizationId: A.orgId }, headers: new Headers({ cookie: member }) });
});
afterAll(teardown);

describe('local ingest route, end to end', () => {
  it('accepts a valid envelope and creates an issue through the issue job', async () => {
    const { state } = await getDeps();
    const list = await state.listIssues(A.orgId, {});
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("TypeError: Cannot read property 'items' of undefined");
    expect(list[0].level).toBe('fatal');
  });
  it('rejects an unknown key and a key for another project', async () => {
    expect((await sendEvent(projA.id, 'nz_pub_doesnotexist000')).status).toBe(401);
    expect((await sendEvent(projA.id, projB.key)).status).toBe(403);
  });
  it('returns 404 in production when a Cloudflare ingest Worker is configured (INGEST_URL)', async () => {
    process.env.DATABASE_URL = 'postgres://unused';
    process.env.INGEST_URL = 'https://in.ingest.example';
    try { expect((await sendEvent(projA.id, projA.key)).status).toBe(404); } finally { delete process.env.DATABASE_URL; delete process.env.INGEST_URL; }
  });
  it('is served here in production without INGEST_URL ("Vercel + Neon" mode)', async () => {
    const { ingestHere } = await import('../src/lib/server/env.ts');
    process.env.DATABASE_URL = 'postgres://unused';
    try { expect(ingestHere()).toBe(true); } finally { delete process.env.DATABASE_URL; }
  });
});

describe('tenancy', () => {
  it("a user of org A gets 404 for org B's issue id", async () => {
    expect((await issue.GET(req('GET', `/api/issues/${issueB}`, { cookie: A.cookie }), params({ id: issueB }))).status).toBe(404);
    expect((await issue.PATCH(req('PATCH', `/api/issues/${issueB}`, { cookie: A.cookie, body: { action: 'resolve' } }), params({ id: issueB }))).status).toBe(404);
    const r = await body(await bulk.POST(req('POST', '/api/issues/bulk', { cookie: A.cookie, body: { ids: [issueB], action: 'ignore' } }), params({})));
    expect(r.updated).toBe(0);
    const { state } = await getDeps();
    expect((await state.getIssue(B.orgId, issueB))?.status).toBe('unresolved');
  });
  it("lists only the caller's own issues", async () => {
    const r = await body(await issues.GET(req('GET', '/api/issues', { cookie: A.cookie }), params({})));
    expect(r.issues.map((i: J) => i.id)).toEqual([issueA]);
  });
  it('the same user sees their own issue', async () => {
    expect((await issue.GET(req('GET', `/api/issues/${issueA}`, { cookie: A.cookie }), params({ id: issueA }))).status).toBe(200);
  });
  it('requires a session', async () => {
    expect((await issues.GET(req('GET', '/api/issues'), params({}))).status).toBe(401);
  });
});

describe('roles', () => {
  it('a member can read and resolve', async () => {
    expect((await issues.GET(req('GET', '/api/issues', { cookie: member }), params({}))).status).toBe(200);
    const r = await issue.PATCH(req('PATCH', `/api/issues/${issueA}`, { cookie: member, body: { action: 'resolve' } }), params({ id: issueA }));
    expect(r.status).toBe(200);
    expect((await body(r)).issue.status).toBe('resolved');
    // local ingest index is updated, so the next event for it is checked for regression
    const d = await getDeps();
    const i = await d.state.getIssue(A.orgId, issueA);
    expect(d.local!.index.get(`${i!.projectId}:${i!.fingerprint}`)).toBe('resolved');
  });
  it('a member cannot change settings, projects, tokens or alert channels', async () => {
    expect((await settings.PATCH(req('PATCH', '/api/settings', { cookie: member, body: { aiEnabled: true } }), params({}))).status).toBe(403);
    expect((await projects.POST(req('POST', '/api/projects', { cookie: member, body: { name: 'x' } }), params({}))).status).toBe(403);
    expect((await tokens.POST(req('POST', '/api/tokens', { cookie: member, body: { name: 't', scopes: ['issues:read'] } }), params({}))).status).toBe(403);
    expect((await tokens.GET(req('GET', '/api/tokens', { cookie: member }), params({}))).status).toBe(403);
    expect((await channels.POST(req('POST', '/api/alerts/channels', { cookie: member, body: { kind: 'email', name: 'x', to: 'a@b.co' } }), params({}))).status).toBe(403);
  });
  it('an admin can change settings', async () => {
    const r = await settings.PATCH(req('PATCH', '/api/settings', { cookie: A.cookie, body: { aiMonthlyCapInr: 900 } }), params({}));
    expect(r.status).toBe(200);
    expect((await body(r)).settings.aiMonthlyCapInr).toBe(900);
  });
  it('alert channel secrets are encrypted and only a hint is returned', async () => {
    const url = 'https://hooks.slack.com/services/T000/B000/secretpartXYZW';
    const r = await body(await channels.POST(req('POST', '/api/alerts/channels', { cookie: A.cookie, body: { kind: 'slack', name: '#oncall', webhookUrl: url } }), params({})));
    expect(JSON.stringify(r)).not.toContain('secretpart');
    expect(r.channel.hint).toBe('••••XYZW');
    const { state } = await getDeps();
    const [row] = await state.listAlertChannels(A.orgId);
    expect(row.configEnc.startsWith('v1.')).toBe(true);
    expect(row.configEnc).not.toContain('secretpart');
  });
});

describe('CSRF origin check', () => {
  it('rejects a cookie-authenticated write from another origin', async () => {
    const r = await projects.POST(req('POST', '/api/projects', { cookie: A.cookie, origin: 'https://evil.example', body: { name: 'x' } }), params({}));
    expect(r.status).toBe(403);
    expect((await body(r)).error).toBe('csrf_origin_mismatch');
  });
  it('rejects a write with no Origin header', async () => {
    const r = await projects.POST(req('POST', '/api/projects', { cookie: A.cookie, origin: null, body: { name: 'x' } }), params({}));
    expect(r.status).toBe(403);
  });
  it('allows the same origin', async () => {
    expect((await projects.POST(req('POST', '/api/projects', { cookie: A.cookie, body: { name: 'Web store', platform: 'web' } }), params({}))).status).toBe(201);
  });
});

describe('debug-file upload', () => {
  let writeTok = '';
  let readTok = '';
  beforeAll(async () => {
    writeTok = (await body(await tokens.POST(req('POST', '/api/tokens', { cookie: A.cookie, body: { name: 'ci', scopes: ['debug-files:write'] } }), params({})))).token;
    readTok = (await body(await tokens.POST(req('POST', '/api/tokens', { cookie: A.cookie, body: { name: 'ro', scopes: ['issues:read'] } }), params({})))).token;
  });
  const upload = (tok: string | null, q: string, data: BodyInit, headers: Record<string, string> = {}) =>
    debugFiles.POST(new Request(`${BASE}/api/debug-files?${q}`, { method: 'POST', headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...headers }, body: data }));

  it('requires a token', async () => {
    expect((await upload(null, `projectId=${projA.id}&release=0193&name=index.android.bundle.map`, 'x')).status).toBe(401);
    expect((await upload('nz_tok_notarealtokenatall123', `projectId=${projA.id}&release=0193&name=a.map`, 'x')).status).toBe(401);
  });
  it('requires the debug-files:write scope', async () => {
    expect((await upload(readTok, `projectId=${projA.id}&release=0193&name=a.map`, 'x')).status).toBe(403);
  });
  it('stores the file and records it', async () => {
    const r = await upload(writeTok, `projectId=${projA.id}&release=0193&name=index.android.bundle.map`, '{"version":3,"sources":[],"mappings":""}');
    expect(r.status).toBe(201);
    const { state, blobs } = await getDeps();
    const [f] = await state.findDebugFiles(A.orgId, projA.id, '0193');
    expect(f.name).toBe('index.android.bundle.map');
    expect(new TextDecoder().decode((await blobs.get(f.blobKey))!)).toContain('"version":3');
  });
  it('accepts multipart', async () => {
    const fd = new FormData();
    fd.set('file', new Blob(['{"version":3}']), 'main.js.map');
    fd.set('projectId', projA.id);
    fd.set('release', '1.4.2');
    expect((await upload(writeTok, '', fd)).status).toBe(201);
  });
  it('rejects files over 20 MB', async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    expect((await upload(writeTok, `projectId=${projA.id}&release=0193&name=big.map`, big)).status).toBe(413);
  });
  it("cannot upload into another org's project", async () => {
    expect((await upload(writeTok, `projectId=${projB.id}&release=0193&name=a.map`, 'x')).status).toBe(404);
  });
  it('rejects path tricks in names', async () => {
    expect((await upload(writeTok, `projectId=${projA.id}&release=0193&name=..%2F..%2Fx`, 'x')).status).toBe(400);
  });
});

describe('internal endpoints', () => {
  const call = (mod: { POST: (r: Request) => Promise<Response> }, auth: string | null, b: unknown) =>
    mod.POST(new Request(`${BASE}/api/internal/x`, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(b) }));

  it('reject a missing or wrong secret', async () => {
    expect((await call(internalKey, null, { publicKey: projA.key })).status).toBe(401);
    expect((await call(internalKey, 'Bearer wrong-secret', { publicKey: projA.key })).status).toBe(401);
    expect((await call(internalKey, `Bearer ${INTERNAL}x`, { publicKey: projA.key })).status).toBe(401);
    expect((await call(internalTriage, 'Bearer nope', { orgId: A.orgId, issueId: issueA })).status).toBe(401);
  });
  it('key lookup works with the right secret', async () => {
    const r = await call(internalKey, `Bearer ${INTERNAL}`, { publicKey: projA.key });
    expect(r.status).toBe(200);
    expect((await body(r)).projectId).toBe(projA.id);
  });
});

describe('cron endpoints', () => {
  const CRON = 'test-cron-secret-0123456789';
  const get = (mod: { GET: (r: Request) => Promise<Response> }, auth: string | null) =>
    mod.GET(new Request(`${BASE}/api/cron/x`, { headers: auth ? { authorization: auth } : {} }));

  it('reject a missing, wrong or unset secret', async () => {
    delete process.env.CRON_SECRET;
    expect((await get(cronUptime, `Bearer ${CRON}`)).status).toBe(401);
    process.env.CRON_SECRET = 'short';
    expect((await get(cronUptime, 'Bearer short')).status).toBe(401);
    process.env.CRON_SECRET = CRON;
    expect((await get(cronUptime, null)).status).toBe(401);
    expect((await get(cronDaily, 'Bearer wrong')).status).toBe(401);
  });
  it('run with the right secret', async () => {
    process.env.CRON_SECRET = CRON;
    const r = await get(cronDaily, `Bearer ${CRON}`);
    expect(r.status).toBe(200);
    const b = await body(r);
    expect(b.ok).toBe(true);
    expect(b.uptime.checked).toBeGreaterThanOrEqual(0);
    delete process.env.CRON_SECRET;
  });
});

describe('production database role', () => {
  it('connects as nazar_app, never as the owner from DATABASE_URL', async () => {
    const { appDatabaseUrl } = await import('../src/lib/server/env.ts');
    process.env.DATABASE_URL = 'postgresql://neondb_owner:ownerpw@ep-x-pooler.ap-south-1.aws.neon.tech/neondb?sslmode=require';
    try {
      delete process.env.NAZAR_APP_DB_PASSWORD;
      expect(() => appDatabaseUrl()).toThrow(/NAZAR_APP_DB_PASSWORD/);
      process.env.NAZAR_APP_DB_PASSWORD = 'app_pw_0123456789abcdefghij';
      const u = new URL(appDatabaseUrl());
      expect(u.username).toBe('nazar_app');
      expect(u.password).toBe('app_pw_0123456789abcdefghij');
      expect(u.host).toBe('ep-x-pooler.ap-south-1.aws.neon.tech');
      expect(u.searchParams.get('sslmode')).toBe('require');
      process.env.NAZAR_APP_DB_ROLE = 'nazar_app_dev';
      expect(new URL(appDatabaseUrl()).username).toBe('nazar_app_dev');
      process.env.NAZAR_APP_DB_ROLE = 'bad role; drop';
      expect(() => appDatabaseUrl()).toThrow(/NAZAR_APP_DB_ROLE/);
    } finally {
      delete process.env.DATABASE_URL;
      delete process.env.NAZAR_APP_DB_PASSWORD;
      delete process.env.NAZAR_APP_DB_ROLE;
    }
  });
});

describe('outgoing email', () => {
  it('picks SMTP over Resend, refuses multi-line headers, and says when nothing is configured', async () => {
    const mail = await import('../src/lib/server/mail.ts');
    const saved = { ...process.env };
    try {
      for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'RESEND_API_KEY', 'EMAIL_FROM']) delete process.env[k];
      expect(mail.mailConfigured()).toBe(false);
      await expect(mail.sendMail({ to: 'a@b.example', subject: 's', text: 't' })).rejects.toThrow(/not configured/);
      process.env.RESEND_API_KEY = 're_x';
      expect(mail.mailConfigured()).toBe(true);
      expect(mail.smtpConfigured()).toBe(false);
      Object.assign(process.env, { SMTP_HOST: 'smtp.gmail.com', SMTP_USER: 'team@example.com', SMTP_PASS: 'app-password' });
      expect(mail.smtpConfigured()).toBe(true);
      expect(mail.mailFrom()).toBe('Nazar <team@example.com>');
      await expect(mail.sendMail({ to: 'a@b.example', subject: 'x\r\nBcc: evil@example.com', text: 't' })).rejects.toThrow(/invalid email header/);
      process.env.EMAIL_FROM = 'Alerts <alerts@example.com>';
      expect(mail.mailFrom()).toBe('Alerts <alerts@example.com>');
    } finally {
      for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'RESEND_API_KEY', 'EMAIL_FROM']) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
    }
  });
});

describe('health', () => {
  it('reports the configured backends without touching the database', async () => {
    const b = await body(health.GET());
    expect(b).toMatchObject({ ok: true, mode: 'local', events: 'memory', files: 'files', ingest: 'here' });
  });
});

describe('ask', () => {
  it('is blocked while AI is off for the org', async () => {
    const r = await ask.POST(req('POST', '/api/ask', { cookie: member, body: { question: 'why?' } }), params({}));
    expect(r.status).toBe(409);
    expect((await body(r)).error).toBe('ai_disabled');
  });
});
