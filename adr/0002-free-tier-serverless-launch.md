# 0002 · Launch on free serverless tiers

- Status: accepted · 2026-12-20

## Context
No budget for infrastructure before revenue. The team already runs on Vercel and Neon. The scale architecture in the business plan (Go ingest, Kafka, self-hosted ClickHouse, Kubernetes) costs about ₹38k a month even at 10k monitored users.

## Decision
Stage 0 runs entirely on free tiers:

| Need | Service |
|---|---|
| Ingest | Cloudflare Workers (free plan allows commercial use) |
| Events and analytics | Tinybird (managed ClickHouse) |
| App state | Neon Postgres |
| Dashboard, API, heavy jobs | Vercel (Hobby until the first paying customer, then Pro) |
| Files | Cloudflare R2 |
| Key cache, async jobs | Workers KV, Cloudflare Queues |
| Rate limits | Upstash Redis |
| Email | Resend |

Free limits were checked in December 2026 and must be re-checked when each account is created.

Design rules that follow:
1. The SDK's disk queue and retries are the buffer. No Kafka at launch.
2. Postgres holds state, not events. It is written only when an issue is new, regresses or a user changes it, so the free database sleeps.
3. Ingest stays under the free 10 ms CPU limit: key check, size limits, validation, scrubbing, a cheap fingerprint, append.
4. Symbolication and AI run once per issue, never per event.
5. Every store sits behind an interface (`EventStore`, `StateStore`, `BlobStore`, `JobQueue`) so a paid or self-hosted implementation replaces it without touching callers.

## Consequences
- Stage 0 carries roughly 100,000 ingest requests a day (about 5–10M events a month).
- Vercel Hobby forbids commercial use, so moving to Pro is required before the first invoice.
- Free tiers have no SLA; paid tiers come before any uptime promise to customers.
- Event-to-issue target is 60 s at this stage instead of 10 s.
