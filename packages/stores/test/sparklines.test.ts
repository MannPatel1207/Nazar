import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryEvents, TinybirdEvents } from '../src/index.ts';
import type { EventRow } from '../src/index.ts';

const row = (fp: string, ts: string, level = 'error', org = 'org_a'): EventRow => ({
  org_id: org, project_id: 'p1', event_id: Math.random().toString(36), fingerprint: fp, fp_method: 'stack', type: 'error', level, ts, received_at: ts,
  platform: 'web', environment: 'production', release: '1.0', bundle: '', exception_type: 'E', message: 'm', user_id: 'u' + ts, screen: '', count: 1, retention_days: 30, payload: '{}'
});

test('memory sparklines: one call, per-fingerprint buckets, org-scoped', async () => {
  const ev = new MemoryEvents();
  await ev.append([
    row('a', '2026-12-20T10:05:00Z'), row('a', '2026-12-20T10:40:00Z', 'fatal'), row('a', '2026-12-20T11:10:00Z'),
    row('b', '2026-12-20T10:15:00Z'), row('c', '2026-12-20T10:15:00Z'), row('a', '2026-12-20T10:20:00Z', 'error', 'org_b')
  ]);
  const out = await ev.sparklines('org_a', { fingerprints: ['a', 'b'], from: '2026-12-20T00:00:00Z', bucketMinutes: 60 });
  assert.deepEqual(Object.keys(out).sort(), ['a', 'b']);
  assert.deepEqual(out.a.map((b) => [b.bucket.slice(11, 16), b.crashes, b.errors]), [['10:00', 1, 1], ['11:00', 0, 1]]);
});

test('tinybird sparklines: calls the issue_sparklines pipe with a pinned-org JWT and groups rows', async () => {
  let url = '';
  let auth = '';
  const ev = new TinybirdEvents({
    baseUrl: 'https://api.tinybird.example', workspaceId: 'ws', adminToken: 'admin',
    fetch: (async (u: string, init: RequestInit) => {
      url = u; auth = String((init.headers as Record<string, string>).authorization);
      return new Response(JSON.stringify({ data: [
        { fingerprint: 'a', bucket: '2026-12-20 10:00:00', crashes: 1, errors: '2', users: 1 },
        { fingerprint: 'b', bucket: '2026-12-20 10:00:00', crashes: 0, errors: 1, users: 1 }
      ] }));
    }) as typeof fetch
  });
  const out = await ev.sparklines('org_a', { fingerprints: ['a', 'b'], from: '2026-12-20T00:00:00Z', bucketMinutes: 60 });
  assert.match(url, /\/v0\/pipes\/issue_sparklines\.json\?/);
  assert.match(url, /fingerprints=a%2Cb/);
  const claims = JSON.parse(Buffer.from(auth.split('.')[1], 'base64url').toString());
  assert.ok(claims.scopes.some((s: { resource: string; fixed_params: { org_id: string } }) => s.resource === 'issue_sparklines' && s.fixed_params.org_id === 'org_a'));
  assert.equal(out.a[0].errors, 2);
  assert.equal(out.b.length, 1);
  assert.deepEqual(await ev.sparklines('org_a', { fingerprints: [], from: '2026-12-20T00:00:00Z', bucketMinutes: 60 }), {});
});
