import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handle, LIMITS } from '../src/handler.ts';
import type { Deps, EventRow, IssueSeenJob, KeyRecord } from '../src/handler.ts';

const vectors = JSON.parse(readFileSync(new URL('../../../protocol/v1/vectors/ingest.json', import.meta.url), 'utf8')).vectors as {
  name: string; envelope: unknown; expect: { status: number; accepted?: number; dropped?: unknown[]; error?: string };
}[];

const KEY: KeyRecord = { orgId: 'o_test', projectId: 'p_test', active: true, allowedOrigins: [], allowedBundleIds: [], retentionDays: 30 };

function fakeDeps(opts: Partial<Deps> & { known?: Set<string>; keyTable?: Record<string, KeyRecord> } = {}) {
  const { known: knownOpt, keyTable, ...over } = opts;
  const rows: EventRow[] = [];
  const jobs: IssueSeenJob[] = [];
  const keys = keyTable ?? { nz_pub_test: KEY };
  const known = knownOpt ?? new Set<string>();
  const deps: Deps = {
    now: () => new Date('2026-12-20T10:00:01Z'),
    keys: { get: async (k) => keys[k] ?? null },
    events: { append: async (r) => { rows.push(...r); } },
    issues: { status: async (p, fp) => (known.has(`${p}:${fp}`) ? 'open' : null) },
    jobs: { enqueue: async (j) => { jobs.push(j); } },
    ...over
  };
  return { deps, rows, jobs };
}

function req(body: BodyInit | null, headers: Record<string, string> = {}, path = '/api/p_test/events', method = 'POST') {
  return new Request('https://in.ingest.example' + path, {
    method,
    body,
    headers: { 'content-type': 'application/json', 'x-key': 'nz_pub_test', ...headers },
    // @ts-expect-error duplex is required by Node for streaming bodies
    duplex: 'half'
  });
}

async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const s = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

const minimal = vectors[0].envelope;

for (const v of vectors) {
  test(`vector: ${v.name}`, async () => {
    const { deps } = fakeDeps();
    const res = await handle(req(JSON.stringify(v.envelope)), deps);
    const body = await res.json();
    assert.equal(res.status, v.expect.status);
    if (v.expect.status === 202) {
      assert.equal(body.accepted, v.expect.accepted);
      assert.deepEqual(body.dropped, v.expect.dropped);
    } else {
      assert.equal(body.error, v.expect.error);
    }
  });
}

test('gzip body is accepted', async () => {
  const { deps, rows } = fakeDeps();
  const res = await handle(req(await gzip(JSON.stringify(minimal)), { 'content-encoding': 'gzip' }), deps);
  assert.equal(res.status, 202);
  assert.equal(rows.length, 1);
});

test('gzip bomb is rejected with 413 before it is fully inflated', async () => {
  const { deps, rows } = fakeDeps();
  const bomb = await gzip(' '.repeat(LIMITS.decompressedBytes * 4));
  assert.ok(bomb.byteLength < LIMITS.gzipBytes, 'bomb must be small on the wire');
  const res = await handle(req(bomb, { 'content-encoding': 'gzip' }), deps);
  assert.equal(res.status, 413);
  assert.equal(rows.length, 0);
});

test('oversized raw body is rejected with 413', async () => {
  const { deps } = fakeDeps();
  const res = await handle(req('x'.repeat(LIMITS.rawBytes + 1)), deps);
  assert.equal(res.status, 413);
});

test('auth and routing errors', async () => {
  const body = JSON.stringify(minimal);
  const cases: [Request, number, string][] = [
    [req(body, { 'x-key': '' }), 401, 'missing_key'],
    [req(body, { 'x-key': 'nz_pub_unknown' }), 401, 'unknown_key'],
    [req(body, {}, '/api/p_other/events'), 403, 'key_project_mismatch'],
    [req(body, { 'content-type': 'text/plain' }), 415, 'unsupported_media_type'],
    [req(body, { 'content-encoding': 'br' }), 415, 'unsupported_encoding'],
    [req('{not json'), 400, 'invalid_json'],
    [req(null, {}, '/api/p_test/events', 'GET'), 405, 'method_not_allowed'],
    [req(body, {}, '/somewhere/else'), 404, 'not_found']
  ];
  for (const [r, status, error] of cases) {
    const { deps } = fakeDeps();
    const res = await handle(r, deps);
    assert.equal(res.status, status, error);
    assert.equal((await res.json()).error, error);
  }
});

test('inactive key is rejected', async () => {
  const { deps } = fakeDeps({ keyTable: { nz_pub_test: { ...KEY, active: false } } });
  assert.equal((await handle(req(JSON.stringify(minimal)), deps)).status, 401);
});

test('origin and app allowlists', async () => {
  const restricted = { nz_pub_test: { ...KEY, allowedOrigins: ['https://shop.example'], allowedBundleIds: [] } };
  let { deps } = fakeDeps({ keyTable: restricted });
  assert.equal((await handle(req(JSON.stringify(minimal), { origin: 'https://evil.example' }), deps)).status, 403);
  ({ deps } = fakeDeps({ keyTable: restricted }));
  const ok = await handle(req(JSON.stringify(minimal), { origin: 'https://shop.example' }), deps);
  assert.equal(ok.status, 202);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://shop.example');

  const app = { nz_pub_test: { ...KEY, allowedBundleIds: ['in.kirana.customer'] } };
  ({ deps } = fakeDeps({ keyTable: app }));
  assert.equal((await handle(req(JSON.stringify(minimal)), deps)).status, 403);
  ({ deps } = fakeDeps({ keyTable: app }));
  assert.equal((await handle(req(JSON.stringify(minimal), { 'x-app-bundle': 'in.kirana.customer' }), deps)).status, 202);
});

test('preflight answers without a key', async () => {
  const { deps } = fakeDeps();
  const res = await handle(new Request('https://in.ingest.example/api/p_test/events', { method: 'OPTIONS', headers: { origin: 'https://shop.example' } }), deps);
  assert.equal(res.status, 204);
  assert.match(res.headers.get('access-control-allow-headers') ?? '', /x-key/);
});

test('store outage returns 503 with Retry-After so the SDK keeps the batch', async () => {
  const { deps, jobs } = fakeDeps({ events: { append: async () => { throw new Error('down'); } } });
  const res = await handle(req(JSON.stringify(minimal)), deps);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('retry-after'), '30');
  assert.equal(jobs.length, 0, 'no issue job for events that were not stored');
});

test('new fingerprint enqueues exactly one issue job per batch; known ones none', async () => {
  const item = (minimal as { items: Record<string, unknown>[] }).items[0];
  const three = { ...(minimal as object), items: [
    item,
    { ...item, id: '1c7e8b63-4b1f-4e4a-8c3d-2d2e3f4a5b6c' },
    { ...item, id: '2d8f9c74-5c2a-4f5b-9d4e-3e3f4a5b6c7d' }
  ] };
  const first = fakeDeps();
  assert.equal((await handle(req(JSON.stringify(three)), first.deps)).status, 202);
  assert.equal(first.rows.length, 3);
  assert.equal(first.jobs.length, 1);
  assert.equal(first.jobs[0].type, 'issue.seen');

  const known = new Set([`p_test:${first.jobs[0].fingerprint}`]);
  const second = fakeDeps({ known });
  await handle(req(JSON.stringify(three)), second.deps);
  assert.equal(second.jobs.length, 0);
});

test('a failed job enqueue does not fail the request', async () => {
  const { deps, rows } = fakeDeps({ jobs: { enqueue: async () => { throw new Error('queue full'); } } });
  const res = await handle(req(JSON.stringify(minimal)), deps);
  assert.equal(res.status, 202);
  assert.equal(rows.length, 1);
});

test('stored rows are scrubbed and tenant-stamped from the key, not the body', async () => {
  const env = {
    v: 1, sdk: { name: 't', version: '1' }, sentAt: '2026-12-20T10:00:00Z',
    items: [{ type: 'message', id: '9e5a6deb-2d9b-4acc-8ebf-0f0a1b2c3d4e', ts: '2026-12-20T09:59:58Z', level: 'error', message: 'refund to aditi@okhdfcbank for 9876543210 failed', tags: { pan: 'ABCPE1234F' } }]
  };
  const { deps, rows } = fakeDeps();
  assert.equal((await handle(req(JSON.stringify(env)), deps)).status, 202);
  assert.equal(rows[0].message, 'refund to [upi] for [phone] failed');
  assert.equal(rows[0].org_id, 'o_test');
  assert.equal(rows[0].project_id, 'p_test');
  assert.ok(!rows[0].payload.includes('9876543210'));
  assert.ok(!rows[0].payload.includes('ABCPE1234F'));
});

test('XSS strings are stored as inert data (rendering is escaped in the dashboard)', async () => {
  const env = { v: 1, sdk: { name: 't', version: '1' }, sentAt: '2026-12-20T10:00:00Z',
    items: [{ type: 'error', id: 'af6b7efc-3eac-4bdd-9fca-1a1b2c3d4e5f', ts: '2026-12-20T09:59:58Z', level: 'error', exception: { type: '<img src=x onerror=alert(1)>', value: '</script><script>alert(1)</script>' } }] };
  const { deps, rows } = fakeDeps();
  assert.equal((await handle(req(JSON.stringify(env)), deps)).status, 202);
  assert.equal(JSON.parse(rows[0].payload).exception.type, '<img src=x onerror=alert(1)>');
});
