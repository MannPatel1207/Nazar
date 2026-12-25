import { cronRoute, purgeTick, uptimeTick } from '@/lib/server/cron.ts';

// Vercel Cron (vercel.json), once a day: retention purge + one uptime round.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const GET = cronRoute(async () => ({ purged: await purgeTick(), uptime: await uptimeTick() }));
