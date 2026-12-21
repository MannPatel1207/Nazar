import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateEnvelope } from '../../../packages/shared/src/envelope.ts';
import { NazarClient, setupBrowser, localStorageAdapter } from '../src/index.ts';
import type { Item } from '../src/index.ts';
import { FakeClock, baseOptions, ingestNetwork, settle } from '../../core/test/helpers.ts';

class FakeXHR {
  status = 0;
  private listeners: Record<string, (() => void)[]> = {};
  open(_m: string, _u: string) {}
  send() {}
  addEventListener(type: string, fn: () => void) { (this.listeners[type] ??= []).push(fn); }
  finish(status: number) { this.status = status; for (const fn of this.listeners.loadend ?? []) fn(); }
}

function fakeWindow() {
  const net = ingestNetwork();
  const appCalls: string[] = [];
  const store = new Map<string, string>();
  const win: any = new EventTarget();
  win.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  win.location = { origin: 'https://shop.example', pathname: '/', href: 'https://shop.example/' };
  win.history = {
    pushState(_s: unknown, _t: string, url: string) { const u = new URL(url, win.location.href); win.location.pathname = u.pathname; win.location.href = u.href; },
    replaceState(_s: unknown, _t: string, url: string) { this.pushState(_s, _t, url); }
  };
  win.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); }
  };
  const consoleCalls: unknown[][] = [];
  win.console = { warn: (...a: unknown[]) => { consoleCalls.push(['warn', ...a]); }, error: (...a: unknown[]) => { consoleCalls.push(['error', ...a]); } };
  win.XMLHttpRequest = FakeXHR;
  win.navigator = { connection: { effectiveType: '4g', saveData: true } };
  const keepalives: (boolean | undefined)[] = [];
  win.fetch = async (url: string, init: any = {}) => {
    if (String(url).startsWith('https://in.ingest.example')) { keepalives.push(init.keepalive); return net.fetch(url, init); }
    appCalls.push(url);
    if (String(url).includes('/fail')) throw new TypeError('Failed to fetch');
    return new Response('{}', { status: String(url).includes('/missing') ? 404 : 200 });
  };
  return { win, net, store, appCalls, keepalives, consoleCalls };
}

function setup() {
  const f = fakeWindow();
  const clock = new FakeClock();
  const client = new NazarClient();
  assert.equal(setupBrowser(client, { ...baseOptions(), window: f.win, clock } as any), true);
  const queued = (): Item[] => JSON.parse(f.store.get('nazar.q.p_test') ?? '[]').map((e: { i: Item }) => e.i);
  return { ...f, client, clock, queued };
}

function errorEvent(error: unknown, message = 'Uncaught') {
  return Object.assign(new Event('error'), { error, message });
}

test('window error and unhandledrejection are captured as unhandled web errors', () => {
  const { win, queued } = setup();
  win.dispatchEvent(errorEvent(new TypeError('from onerror')));
  win.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new Error('from promise') }));
  win.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'plain string reason' }));
  win.dispatchEvent(new Event('error')); // resource error: no message, no error -> ignored
  const q = queued();
  assert.equal(q.length, 3);
  assert.equal(q[0].exception?.type, 'TypeError');
  assert.equal(q[0].handled, false);
  assert.equal(q[0].platform, 'web');
  assert.equal(q[0].tags?.mechanism, 'onerror');
  assert.equal(q[1].tags?.mechanism, 'unhandledrejection');
  assert.equal(q[2].exception?.value, 'plain string reason');
  assert.deepEqual(q[0].device, { net: '4g', lowData: true });
});

test('fetch and XHR breadcrumbs: method, path without query, status, duration', async () => {
  const { win, client, queued, clock } = setup();
  await win.fetch('https://shop.example/api/orders?token=secret&page=2', { method: 'post' });
  await win.fetch('/api/missing#frag');
  await assert.rejects(win.fetch('https://cdn.other.example/fail?x=1'));
  const xhr = new win.XMLHttpRequest();
  xhr.open('GET', '/api/cart?session=abc');
  xhr.send();
  clock.t += 42;
  xhr.finish(500);
  await settle();
  client.captureMessage('m', 'info');
  const crumbs = queued()[0].breadcrumbs!.map((b) => b.m);
  assert.deepEqual(crumbs, [
    'POST /api/orders 200 0ms',
    'GET /api/missing 404 0ms',
    'GET https://cdn.other.example/fail failed 0ms',
    'GET /api/cart 500 42ms'
  ]);
  assert.ok(!JSON.stringify(queued()).includes('secret'));
});

test("the SDK's own requests produce no breadcrumbs and use keepalive on pagehide", async () => {
  const { win, client, net, queued, keepalives } = setup();
  client.captureMessage('first', 'info');
  win.dispatchEvent(new Event('pagehide'));
  await client.transport!.whenIdle();
  assert.equal(net.rows.length, 1);
  assert.deepEqual(keepalives, [true]);
  client.captureMessage('second', 'info');
  assert.equal(queued()[0].breadcrumbs, undefined);
});

test('visibilitychange to hidden flushes', async () => {
  const { win, client, net } = setup();
  client.captureMessage('x', 'info');
  win.document.visibilityState = 'hidden';
  win.document.dispatchEvent(new Event('visibilitychange'));
  await client.transport!.whenIdle();
  assert.equal(net.rows.length, 1);
});

test('console.warn / console.error breadcrumbs still call the original console', () => {
  const { win, client, queued, consoleCalls } = setup();
  win.console.warn('low stock', { sku: 'A1' });
  const err = new Error('render failed');
  win.console.error(err);
  client.captureMessage('m', 'info');
  assert.deepEqual(queued()[0].breadcrumbs!.map((b) => b.m), ['[warn] low stock {"sku":"A1"}', '[error] Error: render failed']);
  assert.deepEqual(consoleCalls, [['warn', 'low stock', { sku: 'A1' }], ['error', err]]);
});

test('history navigation breadcrumbs drop the query string', () => {
  const { win, client, queued } = setup();
  win.history.pushState({}, '', '/cart?coupon=X');
  win.history.replaceState({}, '', '/checkout');
  win.location.pathname = '/cart';
  win.dispatchEvent(new Event('popstate'));
  client.captureMessage('m', 'info');
  assert.deepEqual(queued()[0].breadcrumbs!.map((b) => b.m), ['/ -> /cart', '/cart -> /checkout', '/checkout -> /cart']);
});

test('close() removes every hook', async () => {
  const { win, client, queued } = setup();
  const fetchBefore = win.fetch;
  await client.close(10);
  assert.notEqual(win.fetch, fetchBefore);
  win.dispatchEvent(errorEvent(new Error('after close')));
  assert.equal(queued().length, 0);
});

test('localStorage adapter is guarded', () => {
  assert.equal(localStorageAdapter({}), undefined);
  assert.equal(localStorageAdapter({ get localStorage() { throw new Error('SecurityError'); } }), undefined);
  const s = localStorageAdapter({ localStorage: { setItem() {}, removeItem() {}, getItem() { throw new Error('denied'); } } })!;
  assert.equal(s.get('k'), null);
});

test('localStorage quota errors fall back to memory without throwing', async () => {
  const f = fakeWindow();
  f.win.localStorage.setItem = (k: string) => { if (k !== '__nazar_probe') throw new Error('QuotaExceededError'); };
  const client = new NazarClient();
  setupBrowser(client, { ...baseOptions(), window: f.win, clock: new FakeClock() } as any);
  assert.ok(client.captureMessage('kept in memory', 'info'));
  assert.equal(await client.flush(), true);
  assert.equal(f.net.rows.length, 1);
  assert.ok(validateEnvelope(f.net.sent[0].json).ok);
});
