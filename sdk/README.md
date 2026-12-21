# Nazar SDKs

| Package | Folder | License | What |
|---|---|---|---|
| `@nazar/browser` | `browser/` | MIT | Web: global errors, HTTP/console/navigation breadcrumbs, localStorage queue |
| `@nazar/react-native` | `react-native/` | MIT | React Native (Hermes and JSC): JS crash handler, promise rejections, error boundary, React Navigation, AppState, MMKV queue, OTA bundle id |
| `@nazar/node` | `node/` | MIT | Node.js: `uncaughtException` / `unhandledRejection`, Express error middleware, file queue |
| `@nazar/core` | `core/` | not published | Event model, scrubbing, queue, batching, compression, retry (see below) |

Every platform package is a single bundle with **zero runtime dependencies**: the core and the
shared protocol code (`packages/shared`: validation and PII scrubbing) are inlined at build time.

## Interim TypeScript core (read this first)

ADR 0003 says the SDK core is **Rust**, shipped compiled (native libraries, WASM for the web,
N-API for Node), with only the thin platform layers open source. This machine has no Rust
toolchain, so `core/` is an **interim TypeScript implementation** of exactly the behaviour that
core must have.

- Platform layers import only from `core/src/index.ts`. That file is the contract: the Rust/WASM
  core must expose the same `NazarClient` surface (`init`, `captureException`, `captureMessage`,
  `addBreadcrumb`, `setUser`, `setTag`, `setScreen`, `withScope`, `flush`, `close`, `onClose`) and
  the same `QueueStorage` / `FetchLike` / `Clock` adapter interfaces, so swapping it in does not
  change the platform layers or their tests.
- The tests under `core/test/` are the behaviour spec the Rust core must also pass (run them
  against the WASM build through the same interface).
- Until then, the core is inlined into the MIT bundles as minified JavaScript. Minified is not
  compiled: anyone can read it. If the core must stay closed, do not publish these packages until
  the Rust core lands.

## Install and init

Use the ingest key and project id from the dashboard (Settings, Ingest). The key is public by
design and safe to ship in an app: it can only send events to its project.

### Web

```sh
npm install @nazar/browser
```

```js
import { Nazar } from '@nazar/browser';

Nazar.init({ key: 'nz_pub_3f…a91c', projectId: 'p_…' });
```

### React Native

```sh
yarn add @nazar/react-native && cd ios && pod install
```

(`pod install` is a no-op today: the interim SDK is pure JS. The Rust core will add native code.)

```js
import { Nazar, NazarErrorBoundary, trackNavigation, mmkvStorage } from '@nazar/react-native';
import { HotUpdater } from '@hot-updater/react-native';
import { MMKV } from 'react-native-mmkv';

Nazar.init({
  key: 'nz_pub_3f…a91c',
  projectId: 'p_…',
  environment: 'production',
  release: { version: '1.4.2', build: '57', channel: 'production' },
  getBundleId: () => HotUpdater.getBundleId(),   // OTA bundle id → release.bundle
  storage: mmkvStorage(new MMKV({ id: 'nazar' })), // crashes survive restarts
  appBundleId: 'in.kirana.customer',               // sent as X-App-Bundle
});

// Navigation: screen breadcrumbs and the current screen on every event
const navigationRef = createNavigationContainerRef();
trackNavigation(navigationRef);

// Render errors
<NazarErrorBoundary fallback={({ error, resetError }) => <ErrorScreen onRetry={resetError} />}>
  <App />
</NazarErrorBoundary>
```

### Node

```sh
npm install @nazar/node
```

```js
import { Nazar, fileStorage } from '@nazar/node';

Nazar.init({ key: 'nz_pub_3f…a91c', projectId: 'p_…', storage: fileStorage('/var/tmp') });
app.use(Nazar.expressErrorHandler()); // after your routes; same as nazarErrorHandler()
```

### Options

| Option | Default | |
|---|---|---|
| `key` | required | Public ingest key (`X-Key`) |
| `projectId` | required | Requests go to `${endpoint}/api/${projectId}/events` |
| `endpoint` | `https://in.ingest.nazar.dev` | Ingest base URL |
| `environment` | — | e.g. `production` |
| `release` | — | `{ version, build?, bundle?, channel? }` |
| `sampleRate` | `1` | 0..1 for non-fatal events; fatal events are always kept |
| `beforeSend` | — | `(item) => item \| null`; runs before scrubbing, so its output is scrubbed too |
| `enabled` | `true` | `false` installs nothing and sends nothing |
| `maxBreadcrumbs` | `30` | at most 100 |
| `appBundleId` | — | sent as `X-App-Bundle` for the app allowlist |
| `storage` | memory | `QueueStorage` (`get(key)` / `set(key, value)`, synchronous) |
| `debug` | `false` | log SDK-internal problems to the console |

API: `captureException(err, ctx?)`, `captureMessage(msg, level, ctx?)`, `addBreadcrumb({ k, m })`,
`setUser({ id })`, `setTag(k, v)`, `setScreen(name)`, `withScope(fn)`, `flush(timeoutMs?)`,
`close(timeoutMs?)`. `ctx` is `{ level?, handled?, tags?, fingerprint?, screen? }`.

## Behaviour spec

Protocol: `protocol/v1` (ADR 0005). Every envelope the SDK emits passes `validateEnvelope` with
nothing dropped; this is tested with pathological inputs.

**Events**
- uuid v4 ids (`crypto.randomUUID`, then `getRandomValues`, then `Math.random`), ISO timestamps.
- `exception.frames` parsed from the JS stack: V8/Chrome/Node (`at fn (file:l:c)`), Hermes
  (`at fn (address at file:l:c)`), Firefox/Safari (`fn@file:l:c`). `frames[0]` is the innermost
  frame. `inApp` is false for `node_modules`, `node:`/`internal/`, native frames, React /
  React DOM / React Native library files and webpack runtime.
- Every field is truncated to the schema limits (strings, 200 frames, 100 breadcrumbs, 50 tags
  with 32-char keys, 8 fingerprint parts, count ≤ 10000).
- Dedupe: an event with the same type, message and top frame as a queued, not-yet-sent event
  within 10 s increments that event's `count` instead of queueing a new one.

**Queue**
- Persistent through `QueueStorage`; every change is a synchronous write, so an event is stored
  before `captureException` returns. Fatal events (and everything else) are on disk before the
  platform's previous crash handler runs. Events left by a crashed session are sent on next init.
- At most 100 queued events; when full the oldest non-fatal event is dropped first.
- If storage throws (quota, private mode), older non-fatal events are shed; if it still fails the
  queue continues in memory.

**Delivery**
- A send is scheduled 5 s after an event is queued, and on `flush()`. One request at a time.
- Batches: ≤ 100 items and ≤ 64 KB gzip (`CompressionStream`); without `CompressionStream`
  (e.g. Hermes) plain JSON ≤ 256 KB. Oversized batches are halved; a single oversized item is
  shrunk (stack, then breadcrumbs, then frames) and dropped only if it still does not fit.
- `2xx`: delivered. `429`/`503`: wait for `Retry-After` (seconds or HTTP date, capped at 1 h);
  even an explicit `flush()` waits. `400`/`401`/`403`/`413`/`415` and other `4xx` except `408`:
  the batch is dropped (it would never succeed). Network errors, `5xx`, `408`: retried with
  exponential backoff 5 s, 10 s, 20 s … capped at 15 min, with up to +25 % jitter.
- Browser: on `pagehide` and `visibilitychange → hidden` the queue is flushed with
  `fetch(…, { keepalive: true })` (keepalive only for bodies ≤ 64 KB).
- The SDK sends with the `fetch` captured before it instruments `fetch`, and the HTTP
  integrations ignore requests to the Nazar endpoint, so the SDK never reports its own traffic.

**Platform hooks**
- Web: `error` and `unhandledrejection` (handled: false); resource-load errors are ignored.
  Breadcrumbs: fetch and XHR (`METHOD /path STATUS 12ms`, query string and fragment removed, origin
  removed for same-origin), `console.warn`/`console.error`, `pushState`/`replaceState`/`popstate`.
- React Native: `ErrorUtils.setGlobalHandler` wraps the previous handler: capture (stored
  synchronously), start a flush, then call the previous handler with the same arguments. Promise
  rejections via `HermesInternal.enablePromiseRejectionTracker`, else
  `promise/setimmediate/rejection-tracking`. AppState changes become breadcrumbs and going to the
  background flushes. `Platform.OS`/`Version` fill `device.os`/`osv`.
- Node: `uncaughtException` and `unhandledRejection` are captured as fatal, flushed for up to
  `shutdownTimeoutMs` (2 s), then — if the SDK is the only listener — the error is printed and the
  process exits with code 1, like Node's default. `--unhandled-rejections=warn|none|
  warn-with-error-code` are honoured. If the app has its own listener, the app decides.
  `nazarErrorHandler()` captures errors that end in a 5xx with tags `http.method`, `http.route`
  (route pattern such as `/api/orders/:id`, else the path) and `http.status`; never the body,
  headers or query string. It always calls `next(err)`.

**Never throws.** Every public method, integration callback and the transport is wrapped; a
failure inside the SDK is swallowed (and logged with `debug: true`). Errors thrown by the app's
own `withScope` callback propagate unchanged.

## Privacy guarantees

- **On-device scrubbing.** Every event is scrubbed with `scrubItem` from `packages/shared` (the
  same rules ingest applies again) before it is queued: storage and the network only ever see
  redacted text. Covered: Aadhaar (Verhoeff-checked), PAN, Indian mobile numbers, email, UPI ids,
  card numbers (Luhn-checked), JWTs, Bearer/Basic tokens, secret query parameters, OTPs. All
  `protocol/v1/vectors/scrub.json` cases are tested against the queued item.
- **User identity is an id only.** `setUser` keeps `id` and discards everything else.
- **No request data.** HTTP breadcrumbs record method, path, status and duration; query strings
  and fragments are removed. The Express middleware never reads bodies or headers.
- Frame file names and function names are not scrubbed (they are needed for symbolication),
  matching ingest.

## Development

```sh
cd sdk
npm install          # dev tooling only: esbuild, typescript, @types/node
npm test             # node:test, no real waits (fake clock)
npm run typecheck    # all packages; core is also checked without DOM types:
npx tsc -p core/tsconfig.json
npm run build        # dist/: index.mjs, index.cjs, .d.ts, sizes printed
```

Tests run the real ingest handler (`services/ingest-worker/src/handler.ts`) with fake stores, so
SDK and server are checked against each other on every run.
