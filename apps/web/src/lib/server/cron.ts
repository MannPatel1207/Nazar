import { runUptimeChecks } from '../../../../../services/jobs/src/uptime.ts';
import { PgEvents } from '../../../../../packages/stores/src/index.ts';
import { HttpError } from './context.ts';
import { errorResponse, json } from './api.ts';
import { getDeps } from './deps.ts';
import { appUrl, env } from './env.ts';
import { log } from './log.ts';
import { sendMail } from './mail.ts';
import { safeEqual } from './security.ts';

// Vercel Cron and the scheduled GitHub Action send `Authorization: Bearer $CRON_SECRET`.
export function requireCronSecret(req: Request): void {
  const secret = process.env.CRON_SECRET ?? '';
  const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (secret.length < 16 || !safeEqual(got, secret)) throw new HttpError(401, 'unauthorized');
}

export async function uptimeTick() {
  const d = await getDeps();
  return runUptimeChecks({
    state: d.state, events: d.events, encKey: d.encKey, dashboardUrl: appUrl(), log,
    resendApiKey: env.resendApiKey || undefined, emailFrom: env.emailFrom, sendEmail: sendMail, hmacSecret: env.webhookHmacSecret
  });
}

export async function purgeTick() {
  const d = await getDeps();
  // Tinybird expires rows by TTL itself; only the Postgres event store needs a purge.
  return d.events instanceof PgEvents ? d.events.purgeExpired() : { events: 0, checks: 0 };
}

export function cronRoute(work: () => Promise<Record<string, unknown>>) {
  return async (req: Request): Promise<Response> => {
    try {
      requireCronSecret(req);
      const result = await work();
      log('cron done', result);
      return json({ ok: true, ...result });
    } catch (e) {
      return errorResponse(e);
    }
  };
}
