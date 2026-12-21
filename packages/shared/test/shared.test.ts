import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scrubString, scrubItem, verhoeffValid, luhnValid } from '../src/scrub.ts';
import { fingerprint, normalizeMessage } from '../src/fingerprint.ts';
import { validateItem } from '../src/envelope.ts';
import type { Item } from '../src/envelope.ts';

const scrubCases = JSON.parse(readFileSync(new URL('../../../protocol/v1/vectors/scrub.json', import.meta.url), 'utf8')).cases as { name: string; in: string; out: string }[];

for (const c of scrubCases) {
  test(`scrub: ${c.name}`, () => assert.equal(scrubString(c.in), c.out));
}

test('checksums', () => {
  assert.equal(verhoeffValid('234567890124'), true);
  assert.equal(verhoeffValid('234567890123'), false);
  assert.equal(luhnValid('4111111111111111'), true);
  assert.equal(luhnValid('4111111111111112'), false);
});

test('scrubbing is linear on hostile input (no ReDoS)', () => {
  const hostile = 'a'.repeat(8000) + '@' + 'b.'.repeat(4000) + '!' + ' 1'.repeat(4000);
  const t0 = performance.now();
  scrubString(hostile);
  assert.ok(performance.now() - t0 < 200, 'scrub took too long');
});

const base: Item = {
  type: 'error', id: '0b6f7a52-3a0e-4d39-9b2f-1c1d2e3f4a5b', ts: '2026-12-20T09:59:58Z', level: 'error',
  exception: { type: 'TypeError', value: 'boom', frames: [{ fn: 'onPay', file: 'app.js', line: 1, col: 100, inApp: true }, { fn: 'lib', file: 'vendor.js', line: 1, col: 5 }] },
  release: { version: '1.4.2', bundle: '0193' }
};

test('scrubItem cleans free text but keeps identifiers', () => {
  const dirty: Item = { ...base, message: undefined, exception: { type: 'Error', value: 'user 9876543210 failed' }, tags: { phone: '+91 98765 43210', order: 'ord_9f21' }, breadcrumbs: [{ t: '2026-12-20T09:59:50Z', k: 'http', m: 'GET /otp?otp=1234' }], user: { id: 'u_1' } };
  const clean = scrubItem(dirty);
  assert.equal(clean.exception?.value, 'user [phone] failed');
  assert.equal(clean.tags?.phone, '[phone]');
  assert.equal(clean.tags?.order, 'ord_9f21');
  assert.equal(clean.breadcrumbs?.[0].m, 'GET /otp?otp=[redacted]');
  assert.equal(clean.user?.id, 'u_1');
  assert.equal(dirty.exception?.value, 'user 9876543210 failed', 'input must not be mutated');
});

test('fingerprint: same bug in the same release groups; another release does not (until stage 2)', async () => {
  const a = await fingerprint('p1', base);
  const b = await fingerprint('p1', { ...base, id: '1c7e8b63-4b1f-4e4a-8c3d-2d2e3f4a5b6c', exception: { ...base.exception!, value: 'different text' } });
  const c = await fingerprint('p1', { ...base, release: { version: '1.4.3', bundle: '01a7' } });
  assert.equal(a.method, 'frames');
  assert.equal(a.hash, b.hash);
  assert.notEqual(a.hash, c.hash);
  assert.equal(a.hash.length, 32);
});

test('fingerprint: prefers in-app frames, isolates projects, honours overrides', async () => {
  const withMoreLib = { ...base, exception: { ...base.exception!, frames: [...base.exception!.frames!, { fn: 'other', file: 'vendor.js', line: 2, col: 9 }] } };
  assert.equal((await fingerprint('p1', base)).hash, (await fingerprint('p1', withMoreLib)).hash);
  assert.notEqual((await fingerprint('p1', base)).hash, (await fingerprint('p2', base)).hash);
  const o = await fingerprint('p1', { ...base, fingerprint: ['checkout', 'cart-missing'] });
  assert.equal(o.method, 'override');
});

test('fingerprint: message fallback ignores numbers and ids', async () => {
  const m1: Item = { type: 'message', id: '2d8f9c74-5c2a-4f5b-9d4e-3e3f4a5b6c7d', ts: '2026-12-20T09:59:58Z', level: 'warning', message: 'Order 1234 failed after 3 retries (id 0b6f7a52-3a0e-4d39-9b2f-1c1d2e3f4a5b)' };
  const m2: Item = { ...m1, message: 'Order 98 failed after 5 retries (id 1c7e8b63-4b1f-4e4a-8c3d-2d2e3f4a5b6c)' };
  assert.equal((await fingerprint('p', m1)).hash, (await fingerprint('p', m2)).hash);
  assert.equal(normalizeMessage('took 1500ms for "abc"'), 'took <n>ms for <str>');
});

test('validateItem rejects oversized and nested unknown fields', () => {
  assert.throws(() => validateItem({ ...base, exception: { type: 'E', value: 'x'.repeat(8193) } }), /too_large:exception.value/);
  assert.throws(() => validateItem({ ...base, release: { version: '1', secret: 'x' } }), /unknown:release.secret/);
  assert.throws(() => validateItem({ ...base, tags: { a: 1 } }), /invalid:tags/);
  assert.throws(() => validateItem({ ...base, count: 0 }), /invalid:count/);
});
