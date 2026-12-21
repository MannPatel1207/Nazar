import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStack, isInApp } from '../src/index.ts';

test('V8 / Chrome stack: frames innermost first, inApp from file', () => {
  const stack = [
    "TypeError: Cannot read properties of undefined (reading 'items')",
    '    at onPlaceOrder (https://shop.example/static/js/main.4f2a.js:1:483920)',
    '    at async Checkout.submit (https://shop.example/static/js/main.4f2a.js:1:120044)',
    '    at new Promise (<anonymous>)',
    '    at https://shop.example/static/js/main.4f2a.js:2:77',
    '    at invokeGuardedCallback (https://shop.example/node_modules/react-dom/cjs/react-dom.development.js:4164:31)',
    '    at eval (eval at compile (https://shop.example/app.js:10:5), <anonymous>:1:1)'
  ].join('\n');
  const f = parseStack(stack);
  assert.equal(f.length, 6);
  assert.deepEqual(f[0], { fn: 'onPlaceOrder', file: 'https://shop.example/static/js/main.4f2a.js', line: 1, col: 483920, inApp: true });
  assert.equal(f[1].fn, 'Checkout.submit');
  assert.deepEqual(f[2], { fn: 'new Promise', file: '<anonymous>', inApp: false });
  assert.deepEqual(f[3], { file: 'https://shop.example/static/js/main.4f2a.js', line: 2, col: 77, inApp: true });
  assert.equal(f[4].inApp, false);
  assert.deepEqual(f[5], { fn: 'eval', file: 'https://shop.example/app.js', line: 10, col: 5, inApp: true });
});

test('V8 header with a multi-line message is ignored', () => {
  const f = parseStack('Error: line one\nline two@not-a-frame.js:1:2\n    at main (/srv/app/index.js:3:9)');
  assert.deepEqual(f, [{ fn: 'main', file: '/srv/app/index.js', line: 3, col: 9, inApp: true }]);
});

test('Node internals and node_modules are not in app', () => {
  const f = parseStack([
    'Error: boom',
    '    at handler (/srv/app/routes/orders.js:12:11)',
    '    at Layer.handle [as handle_request] (/srv/app/node_modules/express/lib/router/layer.js:95:5)',
    '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)'
  ].join('\n'));
  assert.deepEqual(f.map((x) => x.inApp), [true, false, false]);
  assert.equal(f[1].fn, 'Layer.handle [as handle_request]');
  assert.equal(f[2].file, 'node:internal/process/task_queues');
});

test('Firefox stack', () => {
  const stack = [
    'onPlaceOrder@https://shop.example/static/js/main.4f2a.js:1:483920',
    'submit/<@https://shop.example/static/js/main.4f2a.js:1:120044',
    '@https://shop.example/static/js/main.4f2a.js:2:77',
    ''
  ].join('\n');
  const f = parseStack(stack);
  assert.equal(f.length, 3);
  assert.deepEqual(f[0], { fn: 'onPlaceOrder', file: 'https://shop.example/static/js/main.4f2a.js', line: 1, col: 483920, inApp: true });
  assert.equal(f[1].fn, 'submit/<');
  assert.deepEqual(f[2], { file: 'https://shop.example/static/js/main.4f2a.js', line: 2, col: 77, inApp: true });
});

test('Safari stack with native code and global code', () => {
  const stack = [
    'onPlaceOrder@https://shop.example/main.js:1:483920',
    'forEach@[native code]',
    'global code@https://shop.example/main.js:5:10'
  ].join('\n');
  const f = parseStack(stack);
  assert.equal(f.length, 3);
  assert.deepEqual(f[1], { fn: 'forEach', file: '[native code]', inApp: false });
  assert.deepEqual(f[2], { fn: 'global code', file: 'https://shop.example/main.js', line: 5, col: 10, inApp: true });
});

test('Hermes stack: "address at" locations and native frames', () => {
  const stack = [
    "TypeError: Cannot read property 'items' of undefined",
    '    at onPlaceOrder (address at index.android.bundle:1:483920)',
    '    at anonymous (address at index.android.bundle:1:120044)',
    '    at forEach (native)',
    '    at handlePress (app:///index.android.bundle:1:9021)',
    '    at invoke (address at /data/user/0/in.kirana/files/node_modules/react-native/Libraries/Pressability/Pressability.js:1:5)'
  ].join('\n');
  const f = parseStack(stack);
  assert.equal(f.length, 5);
  assert.deepEqual(f[0], { fn: 'onPlaceOrder', file: 'index.android.bundle', line: 1, col: 483920, inApp: true });
  assert.deepEqual(f[1], { file: 'index.android.bundle', line: 1, col: 120044, inApp: true });
  assert.deepEqual(f[2], { fn: 'forEach', file: 'native', inApp: false });
  assert.equal(f[3].file, 'app:///index.android.bundle');
  assert.equal(f[4].inApp, false);
});

test('junk and empty input', () => {
  assert.deepEqual(parseStack(undefined), []);
  assert.deepEqual(parseStack(''), []);
  assert.deepEqual(parseStack('no frames here\njust text'), []);
  assert.equal(isInApp(undefined), false);
  assert.equal(isInApp('webpack-internal:///./src/App.tsx'), true);
});

test('a real V8 error from this runtime parses', () => {
  function thrower(): never { throw new RangeError('real'); }
  try { thrower(); } catch (e) {
    const f = parseStack((e as Error).stack);
    assert.equal(f[0].fn, 'thrower');
    assert.match(f[0].file ?? '', /stack\.test\.ts$/);
    assert.equal(f[0].inApp, true);
  }
});
