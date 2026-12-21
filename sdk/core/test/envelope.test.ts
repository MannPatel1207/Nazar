// Every envelope the SDK produces must pass validateEnvelope with nothing dropped, including
// pathological inputs that hit every schema size limit. Scrubbing happens on the device.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateEnvelope } from '../../../packages/shared/src/envelope.ts';
import { NazarClient } from '../src/index.ts';
import type { Item } from '../src/index.ts';
import { FakeClock, baseOptions, decodeBody, mapStorage } from './helpers.ts';
import type { SentRequest } from './helpers.ts';

function recorder() {
  const sent: SentRequest[] = [];
  return {
    sent,
    fetch: async (url: string, init: any) => {
      sent.push({ url, init, json: await decodeBody(init), status: 202 });
      return new Response('{"accepted":1,"dropped":[]}', { status: 202 });
    }
  };
}

function setup(extra: Record<string, unknown> = {}) {
  const clock = new FakeClock();
  const rec = recorder();
  const storage = mapStorage();
  const client = new NazarClient();
  assert.equal(client.init({ ...baseOptions(), fetch: rec.fetch, clock, storage, platform: 'web', sdk: { name: 'nazar.test', version: '0.1.0' }, ...extra } as any), true);
  const queued = (): Item[] => JSON.parse(storage.map.get('nazar.q.p_test') ?? '[]').map((e: { i: Item }) => e.i);
  return { client, clock, rec, storage, queued };
}

function assertValid(env: unknown) {
  const r = validateEnvelope(env);
  assert.ok(r.ok, r.ok ? '' : r.error);
  if (r.ok) assert.deepEqual(r.dropped, [], JSON.stringify(r.dropped));
}

test('ordinary error and message items are valid protocol v1', async () => {
  const { client, rec } = setup({ device: { os: 'web' } });
  client.setUser({ id: 'u_1' });
  client.setTag('orderId', 'ord_9');
  client.setScreen('Checkout');
  client.addBreadcrumb({ k: 'nav', m: 'Cart -> Checkout' });
  client.captureException(new TypeError('boom'));
  client.captureMessage('payment polling gave up', 'warning');
  client.captureException('a string was thrown');
  client.captureException({ weird: true });
  client.captureException(null);
  client.captureException(Object.assign(new Error('no stack'), { stack: undefined }));
  assert.equal(await client.flush(), true);
  assert.equal(rec.sent.length, 1);
  const env = rec.sent[0].json;
  assertValid(env);
  assert.equal(env.items.length, 6);
  const [e0, m] = env.items;
  assert.equal(e0.type, 'error');
  assert.equal(e0.exception.type, 'TypeError');
  assert.ok(e0.exception.frames.length > 0);
  assert.equal(e0.user.id, 'u_1');
  assert.equal(e0.screen, 'Checkout');
  assert.equal(e0.tags.orderId, 'ord_9');
  assert.equal(e0.platform, 'web');
  assert.deepEqual(e0.release, { version: '1.4.2' });
  assert.equal(m.type, 'message');
  assert.equal(m.level, 'warning');
  assert.equal(env.items[2].exception.type, 'NonError');
  assert.equal(rec.sent[0].url, 'https://in.ingest.example/api/p_test/events');
  assert.equal(rec.sent[0].init.headers['x-key'], 'nz_pub_test');
  assert.equal(rec.sent[0].init.headers['content-encoding'], 'gzip');
});

test('oversized everything is truncated to the schema limits', async () => {
  const { client, rec } = setup({ maxBreadcrumbs: 500, release: { version: 'v'.repeat(100), build: 'b'.repeat(100), bundle: 'x'.repeat(300), channel: 'c'.repeat(100) }, environment: 'e'.repeat(100), device: { os: 'o'.repeat(50), osv: 'v'.repeat(50), model: 'm'.repeat(100), net: 'n'.repeat(30) } });
  client.setUser({ id: 'u'.repeat(300) });
  for (let i = 0; i < 80; i++) client.setTag(`tag_${i}_${'k'.repeat(40)}`, 'v'.repeat(500));
  client.setScreen('s'.repeat(1000));
  for (let i = 0; i < 300; i++) client.addBreadcrumb({ k: 'log', m: 'm'.repeat(5000) });
  const err = new Error('x'.repeat(20000));
  err.name = 'N'.repeat(1000);
  err.stack = 'Error: big\n' + Array.from({ length: 400 }, (_, i) => `    at ${'f'.repeat(700)}${i} (https://a.example/${'p'.repeat(1500)}.js:${i}:${i})`).join('\n');
  client.captureException(err, { fingerprint: Array.from({ length: 20 }, () => 'z'.repeat(500)) });
  client.captureMessage('y'.repeat(20000), 'info');
  assert.equal(await client.flush(), true);
  for (const s of rec.sent) assertValid(s.json);
  const items = rec.sent.flatMap((s) => s.json.items);
  assert.equal(items.length, 2);
  const e = items.find((i: Item) => i.type === 'error');
  assert.ok(e.breadcrumbs.length <= 100);
  assert.ok(Object.keys(e.tags).length <= 50);
});

test('every scrub vector is redacted before the item is queued (on-device)', async () => {
  const cases = JSON.parse(readFileSync(new URL('../../../protocol/v1/vectors/scrub.json', import.meta.url), 'utf8')).cases as { name: string; in: string; out: string }[];
  for (const c of cases) {
    const { client, queued, storage } = setup();
    client.addBreadcrumb({ k: 'log', m: c.in });
    client.setTag('t', c.in);
    client.captureMessage(c.in, 'error');
    client.captureException(new Error(c.in));
    const [m, e] = queued();
    assert.equal(m.message, c.out, c.name);
    assert.equal(m.breadcrumbs?.[0].m, c.out, c.name);
    assert.equal(m.tags?.t, c.out, c.name);
    assert.equal(e.exception?.value, c.out, c.name);
    if (c.in !== c.out) assert.ok(!(storage.map.get('nazar.q.p_test') ?? '').includes(c.in), `raw PII reached storage: ${c.name}`);
  }
});

test('beforeSend runs before scrubbing and can drop events; sampleRate keeps fatals', async () => {
  const { client, queued } = setup({
    beforeSend: (item: Item) => (item.message === 'drop me' ? null : { ...item, tags: { added: 'call 9876543210' } }),
    sampleRate: 0
  });
  client.captureMessage('drop me', 'error', { level: 'fatal' });
  client.captureMessage('sampled out', 'error');
  client.captureMessage('kept', 'error', { level: 'fatal' });
  const q = queued();
  assert.equal(q.length, 1);
  assert.equal(q[0].message, 'kept');
  assert.equal(q[0].tags?.added, 'call [phone]');
});

test('setUser keeps only the id', () => {
  const { client, queued } = setup();
  client.setUser({ id: 42, name: 'Aditi', email: 'a@b.co', phone: '9876543210' } as any);
  client.captureMessage('m', 'info');
  assert.deepEqual(queued()[0].user, { id: '42' });
});

test('withScope applies temporary tags only inside the callback', () => {
  const { client, queued } = setup();
  client.setTag('global', '1');
  client.withScope((s) => { s.setTag('inner', '1'); s.setFingerprint(['custom']); client.captureMessage('in', 'info'); });
  client.captureMessage('out', 'info');
  const [a, b] = queued();
  assert.deepEqual(a.tags, { global: '1', inner: '1' });
  assert.deepEqual(a.fingerprint, ['custom']);
  assert.deepEqual(b.tags, { global: '1' });
  assert.equal(b.fingerprint, undefined);
});

test('maxBreadcrumbs default 30, ring buffer keeps the latest', () => {
  const { client, queued } = setup();
  for (let i = 0; i < 40; i++) client.addBreadcrumb({ k: 'tap', m: `b${i}` });
  client.captureMessage('m', 'info');
  const crumbs = queued()[0].breadcrumbs ?? [];
  assert.equal(crumbs.length, 30);
  assert.equal(crumbs[29].m, 'b39');
});

test('disabled or misconfigured clients are inert and never throw', async () => {
  const c = new NazarClient();
  assert.equal(c.init({ key: '', projectId: 'p' }), false);
  assert.equal(c.captureException(new Error('x')), undefined);
  assert.equal(await c.flush(), true);
  const d = new NazarClient();
  assert.equal(d.init({ ...baseOptions(), enabled: false }), false);
  assert.equal(d.captureMessage('x'), undefined);
});
