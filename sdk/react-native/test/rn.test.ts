// React Native layer with injected RN APIs: runs in plain Node, no react-native import.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateEnvelope } from '../../../packages/shared/src/envelope.ts';
import { NazarClient } from '../../core/src/index.ts';
import type { Item } from '../../core/src/index.ts';
import { setupReactNative, mmkvStorage } from '../src/setup.ts';
import type { RNDeps, RejectionTrackerOptions } from '../src/setup.ts';
import { createErrorBoundary } from '../src/boundary.ts';
import { trackNavigation } from '../src/navigation.ts';
import { FakeClock, baseOptions, ingestNetwork } from '../../core/test/helpers.ts';

function fakeMMKV() {
  const m = new Map<string, string>();
  return { m, getString: (k: string) => m.get(k), set: (k: string, v: string) => { m.set(k, v); } };
}

function fakeErrorUtils() {
  let handler: ((e: unknown, fatal?: boolean) => void) | undefined;
  return {
    getGlobalHandler: () => handler,
    setGlobalHandler: (h: (e: unknown, fatal?: boolean) => void) => { handler = h; },
    fire: (e: unknown, fatal: boolean) => handler?.(e, fatal)
  };
}

function setup(depsOver: Partial<RNDeps> = {}, optsOver: Record<string, unknown> = {}) {
  const mmkv = fakeMMKV();
  const net = ingestNetwork();
  const eu = fakeErrorUtils();
  const prevCalls: { error: unknown; fatal?: boolean; queuedAtCall: Item[] }[] = [];
  const queued = (): Item[] => JSON.parse(mmkv.m.get('nazar.q.p_test') ?? '[]').map((e: { i: Item }) => e.i);
  eu.setGlobalHandler((error, fatal) => { prevCalls.push({ error, fatal, queuedAtCall: queued() }); });
  let appListener: ((s: string) => void) | undefined;
  const appState = { currentState: 'active', addEventListener: (_t: 'change', fn: (s: string) => void) => { appListener = fn; return { remove: () => { appListener = undefined; } }; } };
  const global: Record<string, any> = { fetch: async () => new Response('{}', { status: 200 }) };
  const client = new NazarClient();
  const ok = setupReactNative(client, {
    ...baseOptions({ release: { version: '1.4.2', build: '57', channel: 'production' } }),
    storage: mmkvStorage(mmkv), fetch: net.fetch, clock: new FakeClock(), ...optsOver
  } as any, { errorUtils: eu, appState, platform: { OS: 'android', Version: 34 }, global, ...depsOver });
  assert.equal(ok, true);
  return { client, eu, prevCalls, queued, net, mmkv, global, appChange: (s: string) => appListener?.(s) };
}

test('global handler persists the fatal before calling the previous handler', () => {
  const { eu, prevCalls } = setup();
  const err = new TypeError("Cannot read property 'items' of undefined");
  eu.fire(err, true);
  assert.equal(prevCalls.length, 1);
  assert.equal(prevCalls[0].error, err);
  assert.equal(prevCalls[0].fatal, true);
  const atCall = prevCalls[0].queuedAtCall;
  assert.equal(atCall.length, 1, 'fatal was already in MMKV when the previous handler ran');
  assert.equal(atCall[0].level, 'fatal');
  assert.equal(atCall[0].handled, false);
  assert.equal(atCall[0].platform, 'react-native');
  assert.deepEqual(atCall[0].device, { os: 'android', osv: '34' });
});

test('non-fatal JS errors are captured as error and still reach the previous handler', () => {
  const { eu, prevCalls, queued } = setup();
  eu.fire(new Error('soft'), false);
  assert.equal(prevCalls[0].fatal, false);
  assert.equal(queued()[0].level, 'error');
});

test('previous handler is called even if capture blows up', () => {
  const { eu, prevCalls, client } = setup();
  (client as any).captureException = () => { throw new Error('sdk bug'); };
  eu.fire(new Error('x'), true);
  assert.equal(prevCalls.length, 1);
});

test('fatal from the previous session is delivered on next launch and passes ingest', async () => {
  const first = setup();
  first.eu.fire(new Error('crash'), true);
  const client = new NazarClient();
  const net = ingestNetwork();
  setupReactNative(client, { ...baseOptions(), storage: mmkvStorage(first.mmkv), fetch: net.fetch, clock: new FakeClock() } as any, { global: {} });
  assert.equal(await client.flush(), true);
  assert.equal(net.rows.length, 1);
  assert.equal(net.rows[0].level, 'fatal');
  assert.ok(validateEnvelope(net.sent[0].json).ok);
});

test('Hermes promise rejection tracking is used when available', () => {
  let opts: RejectionTrackerOptions | undefined;
  const fallback = { enable: () => { throw new Error('should not use fallback'); } };
  const { queued } = setup({ hermes: { hasPromise: () => true, enablePromiseRejectionTracker: (o) => { opts = o; } }, rejectionTracking: fallback });
  assert.equal(opts?.allRejections, true);
  opts!.onUnhandled(1, new Error('rejected'));
  assert.equal(queued()[0].tags?.mechanism, 'unhandledrejection');
  assert.equal(queued()[0].handled, false);
});

test('falls back to promise/setimmediate/rejection-tracking without Hermes', () => {
  let opts: RejectionTrackerOptions | undefined;
  const { queued } = setup({ rejectionTracking: { enable: (o) => { opts = o; } } });
  opts!.onUnhandled(3, 'string reason');
  assert.equal(queued()[0].exception?.value, 'string reason');
});

test('release carries the OTA bundle id from getBundleId (hot-updater)', async () => {
  const { client, net } = setup({}, { getBundleId: () => '0193a1b2-ota' });
  client.captureMessage('m', 'info');
  await client.flush();
  assert.equal(net.rows[0].bundle, '0193a1b2-ota');
  assert.deepEqual(JSON.parse(net.rows[0].payload).release, { version: '1.4.2', build: '57', bundle: '0193a1b2-ota', channel: 'production' });
});

test('AppState changes become breadcrumbs; background triggers a flush', async () => {
  const { client, appChange, queued, net } = setup();
  client.captureMessage('before', 'info');
  appChange('background');
  await client.transport!.whenIdle();
  assert.equal(net.rows.length, 1);
  appChange('active');
  client.captureMessage('after', 'info');
  assert.deepEqual(queued()[0].breadcrumbs!.map((b) => b.m), ['active -> background', 'background -> active']);
});

test('fetch breadcrumbs on the RN global', async () => {
  const { client, global, queued } = setup();
  await global.fetch('https://api.kirana.example/v1/orders?phone=9876543210', { method: 'GET' });
  client.captureMessage('m', 'info');
  assert.equal(queued()[0].breadcrumbs![0].m, 'GET https://api.kirana.example/v1/orders 200 0ms');
});

test('trackNavigation: screen breadcrumbs and current screen on items', () => {
  const { client, queued } = setup();
  let route = 'Home';
  let listener: (() => void) | undefined;
  const ref = { getCurrentRoute: () => ({ name: route }), addListener: (_t: 'state', fn: () => void) => { listener = fn; return () => { listener = undefined; }; }, isReady: () => true };
  const unsub = trackNavigation(ref, () => client);
  route = 'Cart'; listener!();
  route = 'Cart'; listener!(); // same screen: no crumb
  route = 'Checkout'; listener!();
  client.captureException(new Error('on checkout'));
  const item = queued()[0];
  assert.equal(item.screen, 'Checkout');
  assert.deepEqual(item.breadcrumbs!.map((b) => `${b.k}:${b.m}`), ['nav:Home', 'nav:Home -> Cart', 'nav:Cart -> Checkout']);
  unsub();
  assert.equal(listener, undefined);
});

test('NazarErrorBoundary reports the error and renders the fallback', () => {
  const { client, queued } = setup();
  class Component { props: any; state: any; constructor(p: any) { this.props = p; } setState(s: any) { this.state = { ...this.state, ...s }; } }
  const Boundary = createErrorBoundary({ Component }, () => client) as any;
  const b = new Boundary({ children: 'child', fallback: ({ error, resetError }: any) => ({ msg: (error as Error).message, resetError }) });
  assert.equal(b.render(), 'child');
  const err = new Error('render crash');
  b.state = Boundary.getDerivedStateFromError(err);
  b.componentDidCatch(err);
  const out = b.render();
  assert.equal(out.msg, 'render crash');
  assert.equal(queued()[0].tags?.mechanism, 'error-boundary');
  out.resetError();
  assert.equal(b.render(), 'child');
  const plain = new Boundary({ fallback: 'Something went wrong' });
  plain.state = { error: err };
  assert.equal(plain.render(), 'Something went wrong');
});

test('close() restores the previous global handler', async () => {
  const { client, eu, prevCalls } = setup();
  await client.close(10);
  eu.fire(new Error('after close'), true);
  assert.equal(prevCalls.length, 1);
  assert.equal(prevCalls[0].queuedAtCall.length, 0);
});
