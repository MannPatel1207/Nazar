import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore } from './helpers.ts';
import { MemoryEvents, PgEvents, PgBlobs, pgliteSql } from '../src/index.ts';
import type { EventRow } from '../src/index.ts';

let n = 0;
const row = (o: Partial<EventRow>): EventRow => ({
  org_id: 'org_a', project_id: 'p1', event_id: 'e' + (++n), fingerprint: 'fa', fp_method: 'stack', type: 'error', level: 'error',
  ts: '2026-12-20T10:05:00.000Z', received_at: '2026-12-20T10:05:01.000Z', platform: 'react-native', environment: 'production',
  release: '1.4.2', bundle: '', exception_type: 'TypeError', message: 'boom', user_id: 'u1', screen: 'Checkout', count: 1,
  retention_days: 30, payload: JSON.stringify({ device: { os: 'Android 14', model: 'Pixel 8' } }), ...o
});

const ROWS: EventRow[] = [
  row({}), row({ ts: '2026-12-20T10:40:00.000Z', level: 'fatal', user_id: 'u2' }), row({ ts: '2026-12-20T11:10:00.000Z', bundle: '0193', user_id: 'u3' }),
  row({ fingerprint: 'fb', ts: '2026-12-20T10:15:00.000Z', platform: 'web', screen: '/cart', payload: '{}' }),
  row({ fingerprint: 'fb', ts: '2026-12-20T12:15:00.000Z', release: '1.4.3', count: 3, project_id: 'p2' }),
  row({ org_id: 'org_b', fingerprint: 'fa', ts: '2026-12-20T10:20:00.000Z' })
];

async function both() {
  const { db } = await freshStore();
  const pg = new PgEvents(pgliteSql(db, 'nazar_app'));
  const mem = new MemoryEvents();
  await pg.append(ROWS);
  await mem.append(ROWS);
  return { db, pg, mem };
}

const from = '2026-12-20T00:00:00.000Z';

test('Postgres events give the same answers as the in-memory reference', async () => {
  const { pg, mem } = await both();
  const sortFp = <T extends { fingerprint: string }>(a: T[]) => [...a].sort((x, y) => x.fingerprint.localeCompare(y.fingerprint));
  assert.deepEqual(sortFp(await pg.issueStats('org_a', { from })), sortFp(await mem.issueStats('org_a', { from })));
  assert.deepEqual(await pg.issueStats('org_a', { from, fingerprints: ['fb'], projectId: 'p2' }), await mem.issueStats('org_a', { from, fingerprints: ['fb'], projectId: 'p2' }));
  assert.deepEqual(await pg.histogram('org_a', { from, bucketMinutes: 60 }), await mem.histogram('org_a', { from, bucketMinutes: 60 }));
  assert.deepEqual(await pg.histogram('org_a', { from, fingerprint: 'fa', bucketMinutes: 30 }), await mem.histogram('org_a', { from, fingerprint: 'fa', bucketMinutes: 30 }));
  assert.deepEqual(await pg.sparklines('org_a', { fingerprints: ['fa', 'fb'], from, bucketMinutes: 60 }), await mem.sparklines('org_a', { fingerprints: ['fa', 'fb'], from, bucketMinutes: 60 }));
  for (const dim of ['release', 'platform', 'screen', 'os', 'model'] as const) {
    assert.deepEqual(await pg.breakdown('org_a', 'fa', dim, from), await mem.breakdown('org_a', 'fa', dim, from), dim);
  }
  const rh = (a: Awaited<ReturnType<PgEvents['releaseHealth']>>) => [...a].sort((x, y) => (x.release + x.bundle).localeCompare(y.release + y.bundle));
  assert.deepEqual(rh(await pg.releaseHealth('org_a', { from })), rh(await mem.releaseHealth('org_a', { from })));
  const ev = await pg.issueEvents('org_a', { fingerprint: 'fa', limit: 2 });
  assert.deepEqual(ev, await mem.issueEvents('org_a', { fingerprint: 'fa', limit: 2 }));
  assert.equal((ev[0].payload as { device?: { os?: string } }).device?.os, 'Android 14');
});

test('Postgres events are isolated per org by row-level security', async () => {
  const { db, pg } = await both();
  const b = await pg.issueStats('org_b', { from });
  assert.equal(b.length, 1);
  assert.equal(b[0].events, 1);
  const [rows] = await pgliteSql(db, 'nazar_app').run('org_a', [{ text: 'select count(*)::int as n from events' }]);
  assert.equal(rows[0].n, 5, 'a query without an org filter still only sees org_a');
  await assert.rejects(pgliteSql(db, 'nazar_app').run('org_a', [{ text: `insert into events (org_id, project_id, event_id, fingerprint, ts) values ('org_b', 'p', 'x', 'f', now())` }]), /row-level security/);
});

test('uptime summary and retention purge', async () => {
  const { db, pg } = await both();
  await pg.appendUptime([
    { org_id: 'org_a', monitor_id: 'm1', ts: '2026-12-20T10:00:00.000Z', ok: 1, status: 200, ms: 100 },
    { org_id: 'org_a', monitor_id: 'm1', ts: '2026-12-20T11:00:00.000Z', ok: 0, status: 500, ms: 300 }
  ]);
  assert.deepEqual(await pg.uptimeSummary('org_a', from), [{ monitorId: 'm1', day: '2026-12-20', okChecks: 1, checks: 2, avgMs: 200 }]);
  assert.deepEqual(await pg.uptimeSummary('org_b', from), []);
  await pg.append([row({ ts: new Date(Date.now() - 40 * 86_400_000).toISOString(), retention_days: 30 })]);
  const purged = await pg.purgeExpired();
  assert.equal(purged.events, 1);
  assert.equal(purged.checks, 0);
  void db;
});

test('Postgres blobs round-trip binary data', async () => {
  const { db } = await freshStore();
  const blobs = new PgBlobs(pgliteSql(db, 'nazar_app'));
  const data = new Uint8Array(100_000).map((_, i) => (i * 31) % 256);
  await blobs.put('org_a/p1/1.0/app.js.map', data, 'application/json');
  assert.deepEqual(await blobs.get('org_a/p1/1.0/app.js.map'), data);
  await blobs.put('org_a/p1/1.0/app.js.map', new Uint8Array([1, 2, 3]));
  assert.deepEqual(await blobs.get('org_a/p1/1.0/app.js.map'), new Uint8Array([1, 2, 3]));
  await blobs.delete('org_a/p1/1.0/app.js.map');
  assert.equal(await blobs.get('org_a/p1/1.0/app.js.map'), null);
});
