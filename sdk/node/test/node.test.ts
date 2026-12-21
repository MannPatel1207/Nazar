import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NazarClient, setupNode, nazarErrorHandler, fileStorage } from '../src/index.ts';
import type { ProcessLike } from '../src/index.ts';
import { FakeClock, baseOptions, ingestNetwork, settle } from '../../core/test/helpers.ts';

function fakeProcess(execArgv: string[] = []) {
  const ee = new EventEmitter() as EventEmitter & ProcessLike & { exits: number[] };
  ee.exits = [];
  ee.exit = (code?: number) => { ee.exits.push(code ?? 0); };
  ee.execArgv = execArgv;
  ee.env = {};
  ee.platform = 'linux';
  ee.version = 'v22.14.0';
  return ee;
}

function setup(execArgv: string[] = []) {
  const proc = fakeProcess(execArgv);
  const net = ingestNetwork();
  const errOut: string[] = [];
  const clock = new FakeClock();
  const client = new NazarClient();
  setupNode(client, { ...baseOptions(), fetch: net.fetch, clock, process: proc, writeErr: (s) => errOut.push(s) } as any);
  return { proc, net, errOut, client, clock };
}

test('uncaughtException: captured as fatal, flushed, then exit(1) like Node', async () => {
  const { proc, net, errOut, client } = setup();
  const err = new Error('unhandled boom');
  proc.emit('uncaughtException', err);
  assert.deepEqual(proc.exits, [], 'does not exit before the flush');
  await client.transport!.whenIdle();
  await settle();
  assert.equal(net.rows.length, 1);
  assert.equal(net.rows[0].level, 'fatal');
  assert.equal(net.rows[0].platform, 'node');
  assert.equal(JSON.parse(net.rows[0].payload).tags.mechanism, 'uncaughtException');
  assert.deepEqual(proc.exits, [1]);
  assert.match(errOut.join(''), /unhandled boom/);
});

test('uncaughtException exits after the flush timeout when the network hangs', async () => {
  const proc = fakeProcess();
  const clock = new FakeClock();
  const client = new NazarClient();
  setupNode(client, { ...baseOptions(), fetch: () => new Promise(() => {}), clock, process: proc, shutdownTimeoutMs: 2000, writeErr: () => {} } as any);
  proc.emit('uncaughtException', new Error('x'));
  await clock.advance(1999);
  assert.deepEqual(proc.exits, []);
  await clock.advance(1);
  assert.deepEqual(proc.exits, [1]);
});

test('with another uncaughtException listener the app decides; we do not exit', async () => {
  const { proc, client, net } = setup();
  proc.on('uncaughtException', () => {});
  proc.emit('uncaughtException', new Error('handled elsewhere'));
  await client.transport!.whenIdle();
  await settle();
  assert.deepEqual(proc.exits, []);
  assert.equal(net.rows.length, 1);
});

test('unhandledRejection keeps the default throw mode: fatal + exit(1)', async () => {
  const { proc, client, net } = setup();
  proc.emit('unhandledRejection', new Error('rejected'), Promise.resolve());
  await client.transport!.whenIdle();
  await settle();
  assert.equal(net.rows[0].level, 'fatal');
  assert.deepEqual(proc.exits, [1]);
});

test('unhandledRejection in --unhandled-rejections=warn mode: error, warning, no exit', async () => {
  const { proc, client, net, errOut } = setup(['--unhandled-rejections=warn']);
  proc.emit('unhandledRejection', 'just a string', Promise.resolve());
  await client.transport!.whenIdle();
  await settle();
  assert.equal(net.rows[0].level, 'error');
  assert.deepEqual(proc.exits, []);
  assert.match(errOut.join(''), /UnhandledPromiseRejectionWarning/);
});

test('express error middleware: 5xx captured with method + route only, then next(err)', async () => {
  const { client, net } = setup();
  const mw = nazarErrorHandler(() => client);
  assert.equal(mw.length, 4, 'Express recognises error middleware by arity');
  const err = new Error('db timeout for 9876543210');
  const nexts: unknown[] = [];
  mw(err, { method: 'post', baseUrl: '/api', route: { path: '/orders/:id' }, path: '/orders/123' } as any, { statusCode: 200 } as any, (e) => nexts.push(e));
  mw(Object.assign(new Error('not found'), { status: 404 }), { method: 'GET', path: '/x' } as any, {} as any, (e) => nexts.push(e));
  mw(new Error('no route'), { method: 'GET', path: '/raw/path' } as any, {} as any, (e) => nexts.push(e));
  assert.equal(nexts.length, 3);
  assert.equal(nexts[0], err);
  await client.flush();
  assert.equal(net.rows.length, 2);
  const p = JSON.parse(net.rows[0].payload);
  assert.deepEqual(p.tags, { 'http.method': 'POST', 'http.route': '/api/orders/:id', 'http.status': '500' });
  assert.equal(net.rows[0].message, 'db timeout for [phone]');
  assert.ok(!net.rows[0].payload.includes('/orders/123'));
  assert.equal(JSON.parse(net.rows[1].payload).tags['http.route'], '/raw/path');
});

test('middleware never throws even with a broken client', () => {
  const mw = nazarErrorHandler(() => { throw new Error('no client'); });
  let called = false;
  mw(new Error('x'), {} as any, {} as any, () => { called = true; });
  assert.equal(called, true);
});

test('fileStorage persists the queue across clients', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nazar-'));
  try {
    const a = new NazarClient();
    a.init({ ...baseOptions(), storage: fileStorage(dir), fetch: () => new Promise(() => {}), clock: new FakeClock() } as any);
    a.captureException(new Error('crash'), { level: 'fatal' });
    const net = ingestNetwork();
    const b = new NazarClient();
    b.init({ ...baseOptions(), storage: fileStorage(dir), fetch: net.fetch, clock: new FakeClock() } as any);
    assert.equal(await b.flush(), true);
    assert.equal(net.rows.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
