import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

// Two modes:
//   production: DATABASE_URL is set. Neon for state; events in Tinybird if configured, else Postgres;
//               files in R2 if configured, else Postgres; ingest on Cloudflare if INGEST_URL is set,
//               else served by this app ("Vercel + Neon" launch mode, ADR 0006).
//   local:      no DATABASE_URL. PGlite + in-memory events + files under .data/, ingest served here.
export const isLocalMode = (): boolean => !process.env.DATABASE_URL;

// Production backends. Each optional service falls back to Postgres (ADR 0006: "Vercel + Neon" mode).
export const useTinybird = (): boolean => Boolean(process.env.TINYBIRD_WORKSPACE_ID && process.env.TINYBIRD_ADMIN_TOKEN);
export const useR2 = (): boolean => Boolean(process.env.R2_ACCOUNT_ID);
// Events are received by this app unless a separate ingest service (Cloudflare Worker) is configured.
export const ingestHere = (): boolean => isLocalMode() || !process.env.INGEST_URL;

// The app connects as a restricted role so row-level security applies (the owner role bypasses
// it). DATABASE_URL is the owner URL; we swap in the app role's credentials.
// Roles are shared by every database of a Neon project, so each environment needs its own role
// name (NAZAR_APP_DB_ROLE, e.g. nazar_app_prod / nazar_app_dev), or their passwords would clash.
export function appDbRole(): string {
  const role = (process.env.NAZAR_APP_DB_ROLE || 'nazar_app').trim();
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error('NAZAR_APP_DB_ROLE must be a lowercase identifier');
  return role;
}

export function appDatabaseUrl(): string {
  if (process.env.APP_DATABASE_URL) return process.env.APP_DATABASE_URL;
  const owner = required('DATABASE_URL');
  const pw = process.env.NAZAR_APP_DB_PASSWORD;
  if (!pw) throw new Error('NAZAR_APP_DB_PASSWORD is not set (the app must not run as the database owner)');
  const u = new URL(owner);
  u.username = appDbRole();
  u.password = pw;
  return u.toString();
}

export function repoRoot(): string {
  return process.env.NAZAR_REPO_ROOT ?? path.resolve(process.cwd(), '../..');
}

export function dataDir(): string {
  return process.env.NAZAR_DATA_DIR ?? path.join(process.cwd(), '.data');
}

export function schemaSql(): string {
  const p = process.env.NAZAR_SCHEMA_PATH ?? path.join(repoRoot(), 'db', 'schema.sql');
  return readFileSync(/*turbopackIgnore: true*/ p, 'utf8');
}

// A random value persisted under .data so local sessions and encrypted rows survive restarts.
// Never used in production: there the real env var is required.
function localSecret(name: string, make: () => string): string {
  const dir = dataDir();
  mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  const file = path.join(/*turbopackIgnore: true*/ dir, name);
  if (existsSync(/*turbopackIgnore: true*/ file)) return readFileSync(/*turbopackIgnore: true*/ file, 'utf8').trim();
  const v = make();
  writeFileSync(/*turbopackIgnore: true*/ file, v, { mode: 0o600 });
  return v;
}

export function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export function encKey(): string {
  if (process.env.ENC_KEY) return process.env.ENC_KEY;
  if (!isLocalMode()) throw new Error('ENC_KEY is not set');
  return localSecret('enc.key', () => randomBytes(32).toString('base64'));
}

export function authSecret(): string {
  if (process.env.BETTER_AUTH_SECRET) return process.env.BETTER_AUTH_SECRET;
  if (!isLocalMode()) throw new Error('BETTER_AUTH_SECRET is not set');
  return localSecret('auth.secret', () => randomBytes(32).toString('base64url'));
}

export function appUrl(): string {
  // Locally, follow the dev server's port (next dev -p sets PORT) so sign-in's origin check matches.
  return (process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
}

export const env = {
  get internalSecret() { return process.env.INTERNAL_SECRET ?? ''; },
  get jobsUrl() { return (process.env.JOBS_URL ?? '').replace(/\/$/, ''); },
  get ingestUrl() { return (process.env.INGEST_URL ?? '').replace(/\/$/, ''); },
  get mcpPublicUrl() { return process.env.MCP_PUBLIC_URL ?? ''; },
  get anthropicApiKey() { return process.env.ANTHROPIC_API_KEY ?? ''; },
  get aiModel() { return process.env.AI_MODEL || undefined; },
  get resendApiKey() { return process.env.RESEND_API_KEY ?? ''; },
  get emailFrom() { return process.env.EMAIL_FROM ?? 'Nazar <no-reply@nazar.dev>'; },
  get webhookHmacSecret() { return process.env.WEBHOOK_HMAC_SECRET || undefined; }
};
