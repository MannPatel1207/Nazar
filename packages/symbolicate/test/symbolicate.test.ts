import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SourceMapGenerator } from 'source-map-js';
import { freshStore } from '../../stores/test/helpers.ts';
import { MemoryBlobs } from '../../stores/src/index.ts';
import { symbolicateFrames, debugFileKey, mapNameFor, culpritFrom } from '../src/index.ts';

const SRC = [
  'export function CheckoutScreen() {',
  '  const { cart } = useCart();',
  '  function onPlaceOrder() {',
  '    const total = cart.items.reduce((s, i) => s + i.price, 0);',
  '    track("checkout_started", { total });',
  '  }',
  '}'
].join('\n');

function makeMap(): Uint8Array {
  const g = new SourceMapGenerator({ file: 'index.android.bundle' });
  g.addMapping({ generated: { line: 1, column: 483919 }, original: { line: 4, column: 18 }, source: 'src/screens/checkout/CheckoutScreen.tsx', name: 'onPlaceOrder' });
  g.addMapping({ generated: { line: 1, column: 9020 }, original: { line: 120, column: 4 }, source: 'node_modules/react-native/Libraries/Pressable.js', name: 'onPress' });
  g.setSourceContent('src/screens/checkout/CheckoutScreen.tsx', SRC);
  return new TextEncoder().encode(g.toString());
}

async function setup() {
  const { store } = await freshStore();
  const { project } = await store.createProject('org_a', { name: 'App', platform: 'react-native' }, 'u1');
  const blobs = new MemoryBlobs();
  const key = debugFileKey('org_a', project.id, '0193', 'index.android.bundle.map');
  const map = makeMap();
  await blobs.put(key, map);
  await store.addDebugFile('org_a', { projectId: project.id, release: '0193', name: 'index.android.bundle.map', blobKey: key, sizeBytes: map.byteLength });
  return { store, blobs, project };
}

const frames = [
  { fn: 'a', file: 'app:///index.android.bundle', line: 1, col: 483920, inApp: true },
  { fn: 'b', file: 'app:///index.android.bundle', line: 1, col: 9021 },
  { fn: 'native', file: undefined }
];

test('maps minified frames to original source with context; library frames marked not in-app', async () => {
  const { store, blobs, project } = await setup();
  const r = await symbolicateFrames({ state: store, blobs }, 'org_a', project.id, '0193', frames);
  assert.equal(r.symbolicated, true);
  assert.deepEqual(r.frames[0].original, { file: 'src/screens/checkout/CheckoutScreen.tsx', line: 4, col: 19, fn: 'onPlaceOrder' });
  assert.equal(r.frames[0].inApp, true);
  assert.match(r.frames[0].context!.line, /cart\.items\.reduce/);
  assert.equal(r.frames[0].context!.pre.length, 3);
  assert.equal(r.frames[1].inApp, false);
  assert.equal(r.frames[1].context, null, 'no sourcesContent for that file');
  assert.equal(r.frames[2].symbolicated, false);
  assert.equal(culpritFrom(r.frames), 'onPlaceOrder in src/screens/checkout/CheckoutScreen.tsx');
});

test('missing map for the release is reported, frames returned unchanged', async () => {
  const { store, blobs, project } = await setup();
  const r = await symbolicateFrames({ state: store, blobs }, 'org_a', project.id, '01a7', frames);
  assert.equal(r.symbolicated, false);
  assert.deepEqual(r.missing, ['index.android.bundle.map']);
  assert.equal(r.frames[0].fn, 'a');
});

test('another org cannot use these maps; corrupt or oversized maps are ignored safely', async () => {
  const { store, blobs, project } = await setup();
  const other = await symbolicateFrames({ state: store, blobs }, 'org_b', project.id, '0193', frames);
  assert.equal(other.symbolicated, false);

  const key = debugFileKey('org_a', project.id, 'bad', 'main.js.map');
  await blobs.put(key, new TextEncoder().encode('{"version":3,"mappings":'));
  await store.addDebugFile('org_a', { projectId: project.id, release: 'bad', name: 'main.js.map', blobKey: key, sizeBytes: 10 });
  const r = await symbolicateFrames({ state: store, blobs }, 'org_a', project.id, 'bad', [{ file: 'https://shop.example/main.js', line: 1, col: 5 }]);
  assert.equal(r.symbolicated, false);
  assert.deepEqual(r.missing, ['main.js.map']);
});

test('map names', () => {
  assert.equal(mapNameFor('app:///index.android.bundle'), 'index.android.bundle.map');
  assert.equal(mapNameFor('https://shop.example/_next/static/chunks/main-abc.js?v=1#x'), 'main-abc.js.map');
  assert.equal(debugFileKey('o', 'p', '1.4.2 (57)', 'a b.map'), 'debug/o/p/1.4.2%20(57)/a%20b.map');
});
