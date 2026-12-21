# 0003 · SDK: compiled Rust core, open platform layers

- Status: accepted · 2026-12-20

## Context
The SDK must behave the same on Android, iOS, React Native and the web, and the owner asked that our implementation not ship as readable JavaScript. Open-source SDKs earn developer trust.

## Decision
- One Rust core (event model, scrubbing, disk queue, batching, compression, retry, payload signing), shipped compiled: `.so` per Android ABI, a static library in an XCFramework for iOS, WebAssembly for the web, N-API prebuilds for Node.
- Thin platform layers (Kotlin, Swift, the React Native TurboModule, the web shim) and the protocol spec are MIT-licensed and public. The Rust core is closed.
- Error hooks that only exist in JavaScript (`window.onerror`, React Native's JS error handler) stay in the thin layers.

## Consequences
- Compiled code is harder to read or change, but nothing on a user's device is impossible to modify. The server validates every request and never trusts the client with quotas, billing or other tenants' data.
- A Rust engineer is needed from spike 3 (hire before it starts).
- Web: the shim is tiny and loads first; the WASM core (target under 250 KB gzip) loads lazily.
