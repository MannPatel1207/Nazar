# Deploying Nazar (Vercel + Neon)

Two environments, one Vercel project (root directory `apps/web`), deployed by Vercel's Git integration:

| Environment | Git branch | Vercel environment | Database |
|---|---|---|---|
| dev | `pre-prod` | Preview (branch `pre-prod`) | Neon database #1 |
| prod | `prod` | Production | Neon database #2 |

Flow: push or merge to `pre-prod` → dev deploys. Open a pull request `pre-prod` → `prod`; CI must
pass; merge → production deploys. Every build runs `npm run db:migrate` (schema, `nazar_app` role,
auth tables, grants) before `next build`, so migrations ship with the code.

## Environment variables (per environment)

| Name | Value |
|---|---|
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | From Neon's Vercel integration (owner role; used by the migration only) |
| `NAZAR_APP_DB_PASSWORD` | Random, 32+ chars `[A-Za-z0-9_-]`. The app connects as `nazar_app` with it |
| `BETTER_AUTH_SECRET` | Random, 32+ bytes |
| `ENC_KEY` | 32 random bytes, base64 (encrypts alert/MCP secrets; never change it after data exists) |
| `APP_URL` | The environment's public URL |
| `CRON_SECRET` | Random, 16+ chars (Vercel Cron and the uptime workflow send it) |
| `AUTH_LOG_CODES` | `1` only until email works: sign-in codes go to the Vercel function log |
| `RESEND_API_KEY`, `EMAIL_FROM` | To email sign-in codes and alerts (Resend free plan) |
| `GITHUB_CLIENT_ID/SECRET`, `GOOGLE_CLIENT_ID/SECRET` | Optional social sign-in |
| `ANTHROPIC_API_KEY` | Optional: Ask Nazar and AI triage |

Later, without code changes: `TINYBIRD_WORKSPACE_ID` + `TINYBIRD_ADMIN_TOKEN` (+ `TINYBIRD_APPEND_TOKEN`),
`R2_ACCOUNT_ID` + `R2_BUCKET` + `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY`, `INGEST_URL` + `INTERNAL_SECRET`.

## GitHub
- Actions secrets for the uptime workflow: `NAZAR_PROD_URL`, `NAZAR_PROD_CRON_SECRET`, `NAZAR_DEV_URL`, `NAZAR_DEV_CRON_SECRET`.
- Branch protection on `prod`: require a pull request and the `ci / test` check.

## Check a deployment
`GET /api/health` → `{"ok":true,"mode":"production","events":"postgres","files":"postgres","ingest":"here","env":"production"}`.
