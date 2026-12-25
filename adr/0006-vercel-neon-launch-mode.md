# ADR 0006: "Vercel + Neon" launch mode

Date: 2026-12-25 · Status: accepted

## Context
ADR 0002 plans Cloudflare Workers (ingest), Tinybird (events), R2 (files) and Neon (state). None of
those accounts existed when we first deployed, and the owner asked to deploy dev and prod on Vercel now.

## Decision
The web app runs the whole product with only Vercel and one Neon database per environment:
- **Events** go to a Postgres `events` table (`PgEvents`), with the same queries as Tinybird.
- **Files** (source maps) go to a Postgres `blobs` table (`PgBlobs`).
- **Ingest** is served by the app at `POST /api/{projectId}/events` with the same handler as the
  Worker; issue jobs run inline, triage runs after the response.
- **Cron**: Vercel Cron once a day (retention purge + uptime); a GitHub Action calls the uptime
  endpoint every 10 minutes because Vercel's free plan only allows daily cron.
- The app connects as the `nazar_app` role so row-level security applies; the owner URL is only
  used by the build-time migration.

Each piece switches to the planned service by setting env vars, with no code change:
`TINYBIRD_*` → Tinybird, `R2_*` → R2, `INGEST_URL` → Cloudflare ingest Worker.

## Consequences
- ₹0 to run, two services to manage.
- Neon free plan: 0.5 GB per project. Events expire per key's retention (default 30 days). Move to
  Tinybird before storage or query time gets tight (roughly a few hundred thousand events).
- Ingest shares the dashboard's function limits; Cloudflare stays the plan for real traffic.
- Vercel Hobby is non-commercial: move to Pro before the first paying customer (ADR 0002).
