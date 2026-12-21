// @nazar/core — INTERIM TypeScript core. ADR 0003 makes the long-term core a compiled Rust
// library (native + WASM). This module is the contract that core must implement: platform
// layers import only from here, so the Rust/WASM build can replace this folder without
// changing them.

export { NazarClient, SDK_VERSION, DEFAULT_ENDPOINT, describeError, dedupeKey } from './client.ts';
export { Scope } from './scope.ts';
export { PersistentQueue, memoryStorage, MAX_QUEUE, DEDUPE_MS } from './queue.ts';
export type { Entry } from './queue.ts';
export { Transport, parseRetryAfter, FLUSH_INTERVAL_MS, BACKOFF_MIN_MS, BACKOFF_MAX_MS } from './transport.ts';
export { parseStack, isInApp } from './stack.ts';
export { fitItem, shrinkItem, LIMITS } from './limits.ts';
export { createNazarApi } from './facade.ts';
export type { NazarApi } from './facade.ts';
export { instrumentFetch, instrumentXhr, instrumentConsole, safe } from './integrations.ts';
export { uuid4, describeUrl, defaultClock } from './util.ts';
export type * from './types.ts';
