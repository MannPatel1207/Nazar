import { cronRoute, uptimeTick } from '@/lib/server/cron.ts';

// Uptime round. Vercel's free plan only runs cron daily, so .github/workflows/uptime.yml calls this
// every 10 minutes. Bearer CRON_SECRET.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const GET = cronRoute(async () => ({ uptime: await uptimeTick() }));
export const POST = GET;
