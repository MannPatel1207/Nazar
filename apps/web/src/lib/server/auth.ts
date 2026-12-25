// Better Auth: email OTP + Google + GitHub sign-in, organizations with owner/admin/member roles.
// Production stores auth tables in Neon (same database as app state). Local mode stores them in
// the same PGlite database the stores use, through a tiny pg-Pool shim for Kysely.

import { betterAuth } from 'better-auth';
import { emailOTP, organization } from 'better-auth/plugins';
import { PostgresDialect } from 'kysely';
import { appDatabaseUrl, appUrl, authSecret, env, isLocalMode, required } from './env.ts';
import { getDeps, type PgliteDb } from './deps.ts';
import { log } from './log.ts';

// Kysely's PostgresDriver needs pool.connect() -> client.query(sql, params) -> {rows, rowCount, command}.
function pglitePool(db: PgliteDb) {
  const client = {
    async query(sql: string, params: unknown[] = []) {
      const r = await db.query(sql, params);
      const command = (/^\s*(\w+)/.exec(sql)?.[1] ?? '').toUpperCase();
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length, command };
    },
    release() {}
  };
  return { connect: async () => client, end: async () => {} };
}

// Local mode only: OTP codes are printed (and kept for tests) instead of emailed.
const OTP_KEY = Symbol.for('nazar.web.lastOtp');
type G = typeof globalThis & { [OTP_KEY]?: Map<string, string> };
export function lastOtpFor(email: string): string | undefined {
  if (!isLocalMode()) return undefined;
  return (globalThis as G)[OTP_KEY]?.get(email.toLowerCase());
}

async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  if (!env.resendApiKey) throw new Error('RESEND_API_KEY is not set');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.resendApiKey}` },
    body: JSON.stringify({ from: env.emailFrom, to: [to], subject, text }),
    signal: AbortSignal.timeout(10_000)
  });
  if (!res.ok) throw new Error(`resend ${res.status}`);
}

async function makeAuth() {
  const local = isLocalMode();
  let database: unknown;
  if (local) {
    const d = await getDeps();
    database = { dialect: new PostgresDialect({ pool: pglitePool(d.local!.db) as never }), type: 'postgres', transaction: false };
  } else {
    const { Pool } = await import('@neondatabase/serverless');
    database = new Pool({ connectionString: process.env.AUTH_DATABASE_URL ?? appDatabaseUrl() });
  }

  const socialProviders: Record<string, { clientId: string; clientSecret: string }> = {};
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) socialProviders.google = { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET };
  if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) socialProviders.github = { clientId: process.env.GITHUB_CLIENT_ID, clientSecret: process.env.GITHUB_CLIENT_SECRET };

  return betterAuth({
    appName: 'Nazar',
    baseURL: appUrl(),
    secret: authSecret(),
    database: database as never,
    trustedOrigins: [appUrl()],
    emailAndPassword: { enabled: false },
    socialProviders,
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
    rateLimit: { enabled: !local || process.env.NAZAR_AUTH_RATE_LIMIT === '1', window: 60, max: 30 },
    databaseHooks: {
      session: {
        create: {
          // New sessions open in the user's first organization, so every page has an active org.
          before: async (session, ctx) => {
            const s = session as typeof session & { activeOrganizationId?: string | null };
            if (s.activeOrganizationId || !ctx) return;
            const m = await ctx.context.adapter.findOne<{ organizationId: string }>({ model: 'member', where: [{ field: 'userId', value: session.userId }] });
            if (m) return { data: { ...session, activeOrganizationId: m.organizationId } };
          }
        }
      }
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        async sendVerificationOTP({ email, otp, type }) {
          if (local) {
            const g = globalThis as G;
            (g[OTP_KEY] ??= new Map()).set(email.toLowerCase(), otp);
            if (process.env.NAZAR_QUIET !== '1') console.log(`\n[nazar local] sign-in code for ${email}: ${otp}\n`);
            return;
          }
          if (type !== 'sign-in' && type !== 'email-verification') return;
          // Before email is set up: with AUTH_LOG_CODES=1 the code goes to the server log, which only
          // people with access to the hosting project can read. Never on when RESEND_API_KEY is set.
          if (!env.resendApiKey && process.env.AUTH_LOG_CODES === '1') {
            console.log(`[nazar] sign-in code for ${email}: ${otp} (AUTH_LOG_CODES=1; set RESEND_API_KEY to email codes instead)`);
            return;
          }
          await sendEmail(email, 'Your Nazar sign-in code', `Your Nazar sign-in code is ${otp}. It expires in 10 minutes.\nIf you did not ask for it, ignore this email.`);
        }
      }),
      organization({
        allowUserToCreateOrganization: true,
        creatorRole: 'owner',
        invitationExpiresIn: 60 * 60 * 48,
        async sendInvitationEmail(data) {
          const url = `${appUrl()}/invite/${encodeURIComponent(data.id)}`;
          if (local) { log('invitation created (local mode, not emailed)', { email: data.email, url }); return; }
          await sendEmail(data.email, `Join ${data.organization.name} on Nazar`,
            `${data.inviter.user.name || data.inviter.user.email} invited you to ${data.organization.name} on Nazar as ${data.role}.\nAccept: ${url}`);
        }
      })
    ]
  });
}

export type Auth = Awaited<ReturnType<typeof makeAuth>>;

const KEY = Symbol.for('nazar.web.auth');
type GA = typeof globalThis & { [KEY]?: Promise<Auth> };

export function getAuth(): Promise<Auth> {
  const g = globalThis as GA;
  if (!g[KEY]) {
    g[KEY] = (async () => {
      const auth = await makeAuth();
      if (isLocalMode()) await migrateAuth(auth);
      return auth;
    })().catch((e) => { delete g[KEY]; throw e; });
  }
  return g[KEY]!;
}

export function resetAuthForTests() { delete (globalThis as GA)[KEY]; }

// Creates or updates Better Auth's tables. Runs automatically in local mode; in production run
// `npm run auth:migrate` once per deploy that changes auth config.
export async function migrateAuth(auth: Auth): Promise<void> {
  const { getMigrations } = await import('better-auth/db/migration');
  const { runMigrations } = await getMigrations(auth.options as never);
  await runMigrations();
}
