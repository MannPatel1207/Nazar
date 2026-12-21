# Phase 0 tracker · weeks 0–6 (started 2026-12-20)

Goal: remove the biggest technical risks and set up everything later phases depend on.
Exit criteria: all 3 spikes pass · every service on a free plan with spend caps · 10 design partners signed · threat model reviewed externally.

| # | Task | Owner | Status |
|---|---|---|---|
| 1 | Record decisions as ADRs (monorepo, free-tier stack, SDK licensing, AI/MCP/Android, protocol v1) | Claude | Done |
| 2 | Monorepo skeleton, zero-dependency test setup | Claude | Done |
| 3 | Protocol v1: JSON schema + golden vectors (ingest, scrubbing) | Claude | Done |
| 4 | Shared code: envelope validation, PII scrubbing (Aadhaar/PAN/UPI/phone/email/card/token/OTP), stage-1 fingerprint | Claude | Done, 45 tests passing |
| 5 | Ingest Worker: limits, gzip-bomb guard, key/origin/app checks, validation, scrubbing, append, issue jobs | Claude | Done (runs against fakes; needs accounts for a live test) |
| 6 | CI with security gates (tests, type check, TruffleHog, Semgrep, Trivy) | Claude | Written; runs once the repo is on GitHub |
| 7 | Threat model v1 | Claude | Draft done; needs external review |
| 8 | Create free accounts with hardware-key MFA: Cloudflare, Tinybird, Neon, Vercel, Upstash, Resend, GitHub org, Razorpay (test mode). Re-check each free limit on its pricing page | You | To do |
| 9 | Buy the domain (only fixed cost, ~₹1,000/year) after a trademark check on the final name | You | To do |
| 10 | Push this repo to a private GitHub repo in the new org; pin CI actions to commit SHAs | You + Claude | To do |
| 11 | **Spike 2 (live):** deploy the ingest Worker to a free Cloudflare account; measure CPU per 64 KB gzip batch (must stay under 10 ms); load Tinybird and check issue queries under 800 ms; confirm Neon sleeps between writes | Claude, after task 8 | Blocked on accounts |
| 12 | **Spike 1:** readable stack traces from a release Hermes OTA build (hot-updater): generate the composed Metro + Hermes source map in the radix OTA pipeline and symbolicate a real crash | Claude + mobile dev | To do |
| 13 | **Spike 3:** Rust core cross-compiled to Android (arm64, armv7, x86_64), iOS and wasm32; measure size and cold start. Needs Rust installed (`rustup`), Android NDK, and a Mac for iOS | Rust engineer (hire) | Blocked on hire / toolchain |
| 14 | Customer discovery: 20 interviews, 10 design-partner letters (our own clients first) | You | To do |
| 15 | Validate the dashboard designs with 5 design partners | You | To do |
| 16 | Hire the Rust/SDK engineer (ADR 0003) | You | To do |
| 17 | Issue job handler, alerts (Slack/Discord/Telegram/webhook/email), uptime checks (`services/jobs`) | Claude | Done, tests passing |
| 18 | Neon schema with row-level security, audit log, Tinybird data sources + 7 endpoints, store package (Neon/PGlite/Tinybird/R2/local) | Claude | Done; real Postgres (PGlite) tests. Neon/Tinybird/R2 untested live |
| 19 | Ask Nazar AI (tool loop, user MCP connections allowlist-only, citations, traces, spend cap) | Claude | Done against a scripted fake API; needs an Anthropic key for a live run |
| 20 | Source-map symbolication + `nazar upload-sourcemaps` CLI | Claude | Done; real Hermes maps are spike 1 |
| 21 | MCP server (7 read-only tools, scoped tokens, rate limits) | Claude | Done; OAuth sign-in not built |
| 22 | JS SDKs: browser, React Native, Node (interim TS core, offline queue, scrubbing) | Claude | Done, 65 tests; not yet run in a real app/browser. **Do not publish** until the Rust core replaces the interim core (ADR 0003) |
| 23 | Dashboard + API (Next.js, Better Auth, org roles, all designed screens, local mode with seed data) | Claude | Done, 27 tests, `next build` passes |

## Test status (2026-12-20)
`npm test` 103/103 · `npm run test:sdk` 65/65 · `npm run test:web` 27/27 · type checks clean · `next build` ok.

## Not built yet (later phases)
Rust native core and Android/iOS native SDKs · session replay · performance tracing · Release Guardian · Rupee Impact · embed widgets · Repro Lab · Close the Loop · billing (Razorpay) · MCP OAuth sign-in · live deploys.
