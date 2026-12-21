# Threat model v1 (STRIDE) · updated 2026-12-20 after the first build

Scope: the free-tier launch stack (ADR 0002). Owner: security consultant to review before P0 exit.

## Assets
Customers' crash data (may contain PII despite scrubbing), customers' source code context (via GitHub MCP), ingest keys, OAuth tokens for connected MCP servers, billing data, our own secrets (Tinybird, Neon, Claude API keys).

## Trust boundaries
1. End-user device → ingest Worker (untrusted input from millions of devices).
2. Customer's CI → debug-file upload (untrusted files: source maps, dSYMs).
3. Dashboard user → query API (authenticated, tenant-scoped).
4. AI client → Nazar MCP server (OAuth, tenant-scoped).
5. Ask Nazar → customer's MCP servers (we act on the user's behalf).
6. Our services → free-tier providers (Cloudflare, Tinybird, Neon, Vercel, Upstash, Resend).

## Threats and mitigations

| # | Threat (STRIDE) | Boundary | Mitigation | Test | Status |
|---|---|---|---|---|---|
| T1 | Leaked public key floods a project and burns quota (D) | 1 | Origin and app allowlists, per-project caps, spike shield, Cloudflare WAF rate rule, fast key rotation | Abuse test in P1 | Allowlists built |
| T2 | Decompression bomb or huge body exhausts the Worker (D) | 1 | 64 KB gzip / 256 KB raw / 1 MB inflated limits enforced while streaming | `gzip bomb is rejected` test | Built |
| T3 | Malformed or oversized fields break storage or UI (T, D) | 1 | Strict schema, per-field length caps, unknown fields dropped | Golden vectors | Built |
| T4 | Stored XSS from event fields shown in the dashboard (T, E) | 1→3 | Events stored as inert data; dashboard renders text only, strict CSP, lint ban on raw HTML | Hostile payload suite in P3 | Ingest side built |
| T5 | PII reaches storage (I) | 1 | Scrubbing on device and again at ingest (Aadhaar, PAN, UPI, phone, email, cards, tokens, OTPs) | `scrub.json` vectors; PII canaries in P2 | Ingest side built |
| T6 | ReDoS in scrubbing rules (D) | 1 | No nested ambiguous quantifiers; bounded input sizes | Hostile-input timing test | Built |
| T7 | Body claims another tenant (S, E) | 1 | Tenant comes only from the key record, never from the body | `tenant-stamped from the key` test | Built |
| T8 | Cross-tenant read through the API or MCP (I) | 3, 4 | Query builder filters by org; Neon row-level security; Tinybird tokens scoped per org | Row-level security tests (packages/stores), cross-org tests in MCP and AI suites | Built (dashboard API isolation tests in apps/web) |
| T9 | Malicious source map / dSYM exploits the parser (E) | 2 | Rust symbolicator compiled to WASM (memory-safe sandbox), size and time limits, fuzzing | Corrupt/oversized map tests (packages/symbolicate); fuzzing when the Rust symbolicator lands | Partly built (interim JS symbolicator at view time, 20 MB cap) |
| T10 | SSRF via remote source-map fetching (I, E) | 2 | No remote fetching; uploads only | Design review | Decided |
| T11 | Prompt injection via crash text or MCP results makes the AI act (T, E) | 5 | Untrusted text fenced and labelled; write tools need user confirmation; read-only MCP at launch | Fencing tests in services/mcp-server and packages/ai; customer MCP tools allowlist-only; injection corpus still to grow | Built (baseline) |
| T12 | Stolen MCP OAuth token (S, I) | 4, 5 | 1-hour tokens, refresh rotation, per-user tokens encrypted, revocation page, audit log | Token hashing/revocation tests; customer MCP tokens AES-GCM encrypted at rest, never stored in traces | Partly built (MCP OAuth 2.1 server not yet; bearer API tokens for now) |
| T13 | Provider outage loses events (D) | 6 | SDK disk queue + retries; ingest returns 503 + Retry-After; no event dropped silently | `store outage returns 503` test | Built |
| T14 | Free-tier account compromise (S, E) | 6 | Hardware-key MFA on every provider account, least-privilege tokens (append-only Tinybird token at ingest), secrets only in provider stores | Account checklist in P0 | Planned |
| T15 | Vendor terms violated (Vercel Hobby commercial use) | 6 | Move to Vercel Pro before the first invoice (upgrade ladder stage 1) | Launch checklist | Decided |
