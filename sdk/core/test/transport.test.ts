// Delivery behaviour against the real ingest handler (services/ingest-worker/src/handler.ts)
// with fake stores, a fake clock and a switchable "network".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { validateEnvelope } from '../../../packages/shared/src/envelope.ts';
import { NazarClient, BACKOFF_MAX_MS, MAX_QUEUE } from '../src/index.ts';
import type { Item } from '../src/index.ts';
import { FakeClock, KEY, baseOptions, ingestNetwork, mapStorage, settle } from './helpers.ts';

function setup(extra: Record<string, unknown> = {}, netOpts: Parameters<typeof ingestNetwork>[0] = {}) {
  const clock = new FakeClock();
  const net = ingestNetwork(netOpts);
  const storage = mapStorage();
  const client = new NazarClient();
  client.init({ ...baseOptions(), fetch: net.fetch, clock, storage, random: () => 0, platform: 'web', sdk: { name: 'nazar.web', version: '0.1.0' }, ...extra } as any);
  const queued = (): Item[] => JSON.parse(storage.map.get('nazar.q.p_test') ?? '[]').map((e: { i: Item }) => e.i);
  const idle = () => client.transport!.whenIdle();
  return { client, clock, net, storage, queued, idle };
}

test('end to end: SDK -> real ingest handle() -> 202, rows stored and scrubbed', async () => {
  const { client, net, queued } = setup();
  client.setUser({ id: 'u_48213' });
  client.addBreadcrumb({ k: 'http', m: 'POST /refund?otp=123456 500' });
  client.captureException(new Error('refund to aditi@okhdfcbank for 9876543210 failed'), { tags: { pan: 'ABCPE1234F' } });
  client.captureMessage('card 4111 1111 1111 1111 declined', 'warning');
  assert.equal(await client.flush(), true);
  assert.equal(net.sent.length, 1);
  assert.equal(net.sent[0].status, 202);
  assert.ok(validateEnvelope(net.sent[0].json).ok);
  assert.equal(net.rows.length, 2);
  const [err, msg] = net.rows;
  assert.equal(err.message, 'refund to [upi] for [phone] failed');
  assert.equal(err.user_id, 'u_48213');
  assert.equal(err.platform, 'web');
  assert.equal(err.release, '1.4.2');
  assert.equal(msg.message, 'card [card] declined');
  for (const r of net.rows) {
    assert.ok(!r.payload.includes('9876543210'));
    assert.ok(!r.payload.includes('ABCPE1234F'));
    assert.ok(!r.payload.includes('123456'));
  }
  assert.equal(queued().length, 0);
});

test('flush happens on its own 5 s after an item is queued', async () => {
  const { client, clock, net, idle } = setup();
  client.captureMessage('later', 'info');
  assert.equal(clock.nextIn(), 5000);
  await clock.advance(4999);
  assert.equal(net.sent.length, 0);
  await clock.advance(1);
  await idle();
  assert.equal(net.sent.length, 1);
  assert.equal(net.rows.length, 1);
});

test('offline: queued, retried with backoff, delivered when the network returns', async () => {
  const { client, clock, net, queued, idle } = setup();
  net.net.mode = 'offline';
  client.captureException(new Error('while offline'));
  assert.equal(await client.flush(), false);
  assert.equal(queued().length, 1);
  const t = client.transport!;
  assert.equal(t.failures, 1);
  assert.equal(clock.nextIn(), 5000); // first backoff step: 5 s (random() = 0 -> no jitter)

  await clock.advance(5000); await idle();
  assert.equal(t.failures, 2);
  assert.equal(clock.nextIn(), 10000);
  await clock.advance(10000); await idle();
  assert.equal(clock.nextIn(), 20000);
  assert.equal(net.sent.length, 3);

  net.net.mode = 'online';
  await clock.advance(20000); await idle();
  assert.equal(net.rows.length, 1);
  assert.equal(queued().length, 0);
  assert.equal(t.failures, 0);
  assert.equal(clock.nextIn(), null);
});

test('backoff is capped at 15 minutes and jittered upward only', async () => {
  const { client, clock, net, idle } = setup({ random: () => 1 });
  net.net.mode = 'offline';
  client.captureMessage('x', 'info');
  await client.flush();
  for (let i = 0; i < 12; i++) { const n = clock.nextIn()!; await clock.advance(n); await idle(); }
  assert.equal(clock.nextIn(), BACKOFF_MAX_MS);
});

test('429 with Retry-After: no request before it expires, even on explicit flush', async () => {
  const { client, clock, net, idle } = setup();
  net.net.mode = { status: 429, headers: { 'retry-after': '120' } };
  client.captureMessage('rate limited', 'info');
  assert.equal(await client.flush(), false);
  assert.equal(net.sent.length, 1);
  assert.equal(clock.nextIn(), 120_000);
  net.net.mode = 'online';
  assert.equal(await client.flush(), false, 'explicit flush waits for Retry-After');
  await clock.advance(119_000); await idle();
  assert.equal(net.sent.length, 1);
  await clock.advance(1000); await idle();
  assert.equal(net.sent.length, 2);
  assert.equal(net.rows.length, 1);
});

test('503 from the store outage keeps the batch (Retry-After from the real handler)', async () => {
  const { client, clock, net, idle, queued } = setup();
  const append = net.deps.events.append;
  net.deps.events.append = async () => { throw new Error('down'); };
  client.captureMessage('store down', 'error');
  assert.equal(await client.flush(), false);
  assert.equal(net.sent[0].status, 503);
  assert.equal(queued().length, 1);
  assert.equal(clock.nextIn(), 30_000);
  net.deps.events.append = append;
  await clock.advance(30_000); await idle();
  assert.equal(net.rows.length, 1);
});

for (const status of [400, 401, 403, 413]) {
  test(`${status} drops the batch (it would never succeed)`, async () => {
    const { client, net, queued, clock } = setup();
    net.net.mode = { status };
    client.captureMessage('doomed', 'error');
    assert.equal(await client.flush(), true);
    assert.equal(queued().length, 0);
    assert.equal(clock.nextIn(), null);
  });
}

test('real 401 from ingest (unknown key) drops the batch', async () => {
  const { client, net, queued } = setup({ key: 'nz_pub_wrong' });
  client.captureMessage('m', 'info');
  await client.flush();
  assert.equal(net.sent[0].status, 401);
  assert.equal(queued().length, 0);
});

test('X-App-Bundle is sent and satisfies the app allowlist', async () => {
  const { client, net } = setup({ appBundleId: 'in.kirana.customer' }, { key: { ...KEY, allowedBundleIds: ['in.kirana.customer'] } });
  client.captureMessage('m', 'info');
  assert.equal(await client.flush(), true);
  assert.equal(net.sent[0].init.headers['x-app-bundle'], 'in.kirana.customer');
  assert.equal(net.rows.length, 1);
});

test('fatal events are written to storage synchronously, before capture returns', () => {
  const { client, storage, net } = setup();
  const before = storage.writes;
  const id = client.captureException(new Error('crash'), { level: 'fatal', handled: false });
  assert.equal(storage.writes, before + 1);
  const stored = JSON.parse(storage.map.get('nazar.q.p_test')!);
  assert.equal(stored[0].i.id, id);
  assert.equal(stored[0].f, 1);
  assert.equal(net.sent.length, 0);
});

test('a crash left in storage is delivered by the next session', async () => {
  const storage = mapStorage();
  const clock = new FakeClock();
  const net = ingestNetwork();
  const first = new NazarClient();
  first.init({ ...baseOptions(), fetch: async () => { throw new Error('app died first'); }, clock, storage } as any);
  first.captureException(new Error('fatal crash'), { level: 'fatal' });

  const second = new NazarClient();
  second.init({ ...baseOptions(), fetch: net.fetch, clock, storage } as any);
  assert.equal(clock.nextIn(), 5000, 'init schedules a send for what was left behind');
  assert.equal(await second.flush(), true);
  assert.equal(net.rows.length, 1);
  assert.equal(net.rows[0].level, 'fatal');
});

test('dedupe: identical errors within 10 s become one item with count', async () => {
  const { client, clock, net, queued } = setup();
  const boom = () => { throw new TypeError('same'); };
  const fire = () => { try { boom(); } catch (e) { client.captureException(e); } };
  for (let i = 0; i < 5; i++) fire();
  assert.equal(queued().length, 1);
  assert.equal(queued()[0].count, 5);
  clock.t += 10_001;
  fire();
  assert.equal(queued().length, 2, 'outside the window a new item starts');
  client.captureException(new TypeError('different message'));
  assert.equal(queued().length, 3);
  await client.flush();
  assert.equal(net.rows[0].count, 5);
});

test('dedupe never bumps an item that is already in flight', async () => {
  const { client, net, queued } = setup();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const realFetch = net.fetch;
  const slow = async (u: string, i: any) => { await gate; return realFetch(u, i); };
  client.init({ ...baseOptions(), fetch: slow, clock: new FakeClock(), storage: mapStorage(), random: () => 0 } as any);
  client.captureMessage('dup', 'info');
  const p = client.flush();
  await settle();
  client.captureMessage('dup', 'info');
  release();
  await p;
  await client.flush();
  assert.equal(net.rows.length, 2);
  assert.deepEqual(net.rows.map((r) => r.count), [1, 1]);
});

test('queue holds at most 100 items, dropping the oldest non-fatal first', () => {
  const { client, queued } = setup();
  client.captureMessage('fatal-0', 'info', { level: 'fatal' });
  for (let i = 0; i < 120; i++) client.captureMessage(`m${i}`, 'info');
  const q = queued();
  assert.equal(q.length, MAX_QUEUE);
  assert.equal(q[0].message, 'fatal-0');
  assert.equal(q[1].message, 'm21');
  assert.equal(q[99].message, 'm119');
});

test('size limits: big batches are split to stay under 64 KB gzip', async () => {
  const { client, net } = setup();
  // Incompressible random text so gzip cannot hide the size.
  for (let i = 0; i < 40; i++) client.captureMessage(randomBytes(6000).toString('base64'), 'info');
  assert.equal(await client.flush(), true);
  assert.ok(net.sent.length > 1, `expected several requests, got ${net.sent.length}`);
  for (const s of net.sent) {
    assert.equal(s.status, 202);
    assert.ok((s.init.body as Uint8Array).byteLength <= 64 * 1024);
    assert.ok(s.json.items.length <= 100);
  }
  assert.equal(net.rows.length, 40);
});

test('without CompressionStream the body is plain JSON and at most 256 KB', async () => {
  const g = globalThis as any;
  const saved = g.CompressionStream;
  g.CompressionStream = undefined;
  try {
    const { client, net } = setup();
    for (let i = 0; i < 100; i++) client.captureMessage(`m${i} ` + 'x'.repeat(8000), 'info');
    assert.equal(await client.flush(), true);
    assert.ok(net.sent.length >= 4);
    for (const s of net.sent) {
      assert.equal(typeof s.init.body, 'string');
      assert.equal(s.init.headers['content-encoding'], undefined);
      assert.ok(Buffer.byteLength(s.init.body as string) <= 256 * 1024);
    }
    assert.equal(net.rows.length, 100);
  } finally {
    g.CompressionStream = saved;
  }
});

test('the SDK never throws: broken storage, throwing fetch, hostile errors', async () => {
  const clock = new FakeClock();
  const client = new NazarClient();
  const storage = { get: () => { throw new Error('io'); }, set: () => { throw new Error('quota'); } };
  client.init({ ...baseOptions(), clock, storage, fetch: () => { throw new Error('sync throw'); } } as any);
  const hostile = { get message() { throw new Error('getter'); }, get stack() { throw new Error('getter'); } };
  assert.doesNotThrow(() => client.captureException(hostile));
  const circular: any = { a: 1 }; circular.self = circular;
  assert.doesNotThrow(() => client.captureException(circular));
  assert.doesNotThrow(() => client.addBreadcrumb(null as any));
  assert.doesNotThrow(() => client.setUser(undefined as any));
  assert.ok(client.captureMessage('still works', 'info'), 'falls back to memory storage');
  assert.equal(await client.flush(), false);
  assert.equal(await client.close(10), false);
});
