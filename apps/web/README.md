# Nazar web: dashboard and API

Next.js 16 (App Router, React Server Components, Turbopack) dashboard and JSON API for Nazar. It imports the repo's own code by relative path: `packages/stores`, `packages/ai`, `packages/symbolicate`, `services/ingest-worker`, `services/jobs` and `db/schema.sql`.

## Run locally (no accounts needed)

Requires Node 22.6 or later.

```sh
cd apps/web
npm install
npm run seed      # optional: demo org, 2 projects and about 200 sample events (stop the dev server first)
npm run dev       # http://localhost:3000
```

Sign in with any email address. In local mode the 6-digit code is printed in the terminal running `npm run dev`. After `npm run seed`, sign in as `demo@kirana.example` to see the demo org (Kirana Express).

Local mode is on whenever `DATABASE_URL` is unset:

| Concern | Local mode | Production |
|---|---|---|
| App state and auth | PGlite in `.data/pg`, schema from `db/schema.sql`, queries run as the `nazar_app` role so row-level security applies | Neon (`DATABASE_URL`) |
| Events | `MemoryEvents`, persisted to `.data/events.jsonl` | Tinybird |
| Debug files | `.data/blobs` | Cloudflare R2 (S3 API) |
| Ingest | This app serves `POST /api/{projectId}/events` with the real `handle()`; issue jobs run inline | Cloudflare Worker; this route returns 404 |
| Secrets | `ENC_KEY` and `BETTER_AUTH_SECRET` are generated once into `.data/` | Env vars, required |
| Sign-in email | Code printed to the console | Resend |

PGlite is single-process. Stop `npm run dev` before running `npm run seed`. Delete `.data/` to start over.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` / `npm start` | Production build and server |
| `npm test` | Vitest: tenancy, roles, CSRF, debug-file upload, internal endpoints, local ingest end to end, AI gating |
| `npm run typecheck` | `tsc --noEmit` (also checks the repo code it imports) |
| `npm run seed` | Local demo data through the real ingest handler. Refuses to run when `DATABASE_URL` is set or `NODE_ENV=production` |
| `npm run auth:migrate` | Creates or updates Better Auth's tables (production; local mode migrates itself) |

## Environment variables

Every variable is described in [.env.example](.env.example). Production needs at least these:

- **Core:** `APP_URL`, `BETTER_AUTH_SECRET`, `ENC_KEY`
- **Databases and storage:** `DATABASE_URL`, `TINYBIRD_WORKSPACE_ID`, `TINYBIRD_ADMIN_TOKEN`, and the `R2_*` variables
- **Talking to the Workers:** `INTERNAL_SECRET`, `JOBS_URL`, `INGEST_URL`
- **Email OTP:** `RESEND_API_KEY`

The rest are optional: Google and GitHub sign-in, `ANTHROPIC_API_KEY` and `MCP_PUBLIC_URL`.

## Pages

- `/` Overview
- `/issues` and `/issues/[id]` Issues and issue detail
- `/releases` Releases
- `/ask` Ask Nazar
- `/connections` MCP connections
- `/onboarding` Add a project
- `/settings?section=…` Settings: general, members, projects and keys, alerts, AI, uptime, audit log
- `/uptime` Uptime
- `/sign-in`, `/welcome` (create an organization) and `/invite/[id]` (accept an invitation)

## API

All routes return JSON. Session routes take the organization from the session's active org (Better Auth), never from the request. Reads need any member. Routes marked admin need an owner or admin.

| Route | Methods | Role / auth |
|---|---|---|
| `/api/auth/*` | Better Auth (OTP, OAuth, organizations) | |
| `/api/issues` | GET `?tab&project&level&release&q&assignee&before&limit` | member |
| `/api/issues/bulk` | POST `{ids, action?, assigneeId?}` | member |
| `/api/issues/[id]` | GET (detail with symbolicated frames), PATCH `{action?: resolve\|resolve_next\|ignore\|unresolve, assigneeId?}` | member |
| `/api/issues/[id]/events` | GET `?offset&limit` | member |
| `/api/overview`, `/api/releases` | GET | member |
| `/api/projects` | GET; POST `{name, platform}` | POST: admin |
| `/api/projects/[id]/keys` | GET | member |
| `/api/projects/[id]/test-event` | POST: a real envelope through the ingest endpoint | member |
| `/api/keys` | PATCH `{publicKey, active?, allowedOrigins?, allowedBundleIds?, retentionDays?}` | admin |
| `/api/keys/rotate` | POST `{projectId}`. Adds a key with the same settings; the old key works until deactivated | admin |
| `/api/settings` | GET; PATCH `{aiEnabled?, aiMonthlyCapInr?}` | PATCH: admin |
| `/api/alerts/channels`, `/api/alerts/rules` | GET; POST | POST: admin |
| `/api/uptime` | GET; POST | POST: admin |
| `/api/alerts/channels/[id]`, `/api/alerts/rules/[id]`, `/api/uptime/[id]` | PATCH; DELETE (deleting a channel removes it from rules) | admin |
| `/api/tokens` | GET; POST (returns the token once) | admin |
| `/api/tokens/[id]` | DELETE | admin |
| `/api/connections` | GET; POST `{name, url, token?, allowedTools}` | POST: admin |
| `/api/connections/[id]` | DELETE | admin |
| `/api/ask` | POST `{question, history}`. Rate-limited to 10 requests per minute per user | member |
| `/api/ask/traces`, `/api/ask/traces/[id]` | GET | member |
| `/api/members` | GET | member |
| `/api/members/invite` | POST | admin |
| `/api/members/[memberId]` | PATCH `{role}`, DELETE | admin (only owners can grant or remove owner) |
| `/api/audit` | GET | admin |
| `/api/debug-files` | POST. Raw body or multipart `file`; `projectId`, `release`, `name`; 20 MB max | `Bearer nz_tok_…` with scope `debug-files:write` |
| `/api/internal/key` | POST `{publicKey}`: key lookup for the ingest Worker's KV misses | `Bearer INTERNAL_SECRET` |
| `/api/internal/triage` | POST `{orgId, issueId}` → `triageIssue` | `Bearer INTERNAL_SECRET` |
| `/api/[projectId]/events` | POST, OPTIONS. Local mode only; 404 in production | public ingest key (`X-Key`) |
| `/api/health` | GET | none |

Upload a source map from CI:

```sh
curl -X POST "$APP_URL/api/debug-files?projectId=p_xxx&release=0193&name=index.android.bundle.map" \
  -H "authorization: Bearer nz_tok_…" --data-binary @index.android.bundle.map
```

`release` is the OTA bundle id if there is one, otherwise the app version. `release` and `name` may only contain `[A-Za-z0-9._-]`.

## Security notes

- **Event data is untrusted.** It is rendered as React text only. The app has no `dangerouslySetInnerHTML` and no markdown rendering, and AI answers are split on `[n]` markers into text and citation chips.
- **Response headers.** `src/proxy.ts` sets a per-request CSP nonce on pages: `script-src 'self' 'nonce-…' 'strict-dynamic'` and `frame-ancestors 'none'`. Styles allow `'unsafe-inline'` because bar widths are style attributes; scripts never get it. `next.config.ts` adds `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`, HSTS (production) and a `default-src 'none'` CSP on `/api/*`.
- **CSRF.** Cookie-authenticated writes must send an `Origin` that matches the host. Bearer-token routes skip this check.
- **Validation and queries.** All input is validated with zod. All SQL goes through `packages/stores` with parameters.
- **Secrets at rest.** Alert channel configs and MCP tokens are encrypted with `ENC_KEY` (AES-GCM). Only the last 4 characters are ever returned. API tokens are stored as sha256 hashes and shown once.
- **Internal endpoints.** These use a constant-time comparison of `Bearer INTERNAL_SECRET`, which must be at least 16 characters.
- **Rate limits.** `/api/ask` has an in-memory per-user limit. **Production with more than one instance should move it to Upstash Redis** (ADR 0002). Better Auth applies its own rate limit to auth routes in production.
- **Audit log.** Writes are audited by the stores. This app also audits invitations, role changes, removals, test events and debug-file uploads.

## Deploy to Vercel

1. Create a Vercel project with **Root Directory `apps/web`**. Turn on "Include files outside the root directory", because the app imports `packages/*`, `services/*` and `db/`. Framework: Next.js. Install and build commands: the defaults.
2. Set the production environment variables from `.env.example`.
3. Database, once:
   1. Run `psql "$DATABASE_URL_OWNER" -f db/schema.sql`.
   2. Run `DATABASE_URL=$DATABASE_URL_OWNER npm run auth:migrate` from `apps/web`.
   3. Re-run the grants at the bottom of `db/schema.sql` so `nazar_app` can use the Better Auth tables.
   4. Point `DATABASE_URL` at the `nazar_app` role.
4. Point the Workers at this deployment:
   - ingest Worker: `KEY_LOOKUP_URL=https://<app>/api/internal/key`
   - jobs Worker: `TRIAGE_URL=https://<app>/api/internal/triage`
   - Both use the same `INTERNAL_SECRET`.
5. **Plan:** Vercel Hobby is fine for the private beta. Hobby forbids commercial use, so **move to Vercel Pro before charging the first customer** (ADR 0002, threat model T15).

`@anthropic-ai/sdk` and `source-map-js` are declared by `packages/ai` and `packages/symbolicate`, but only `apps/web` is installed on Vercel. So they are also dependencies here, and `next.config.ts` aliases them to this folder's `node_modules`.

## Not done yet / known gaps

- **Edit and delete** for alert rules, channels and monitors exist in the API; the settings screens still only offer create.
- **Release Guardian** is a placeholder card ("coming in Phase 6").
- **Revenue at risk** from the designs is not shown because there is no revenue data yet. **Crash-free** is computed over users who sent events, not sessions, until SDK sessions exist. **Performance, Replays and Logs** are shown as "soon" in the sidebar.
- **Overview "users affected"** is the per-release sum of distinct users, which overcounts users seen on two releases. `EventQuery` has no org-wide distinct-user query.
