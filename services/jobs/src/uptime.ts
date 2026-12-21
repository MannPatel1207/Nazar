import type { EventAppender, StateStore, UptimeMonitor } from '../../../packages/stores/src/index.ts';
import { dispatch } from './alerts.ts';
import type { AlertDeps } from './alerts.ts';

export interface UptimeDeps extends AlertDeps { state: StateStore; events: EventAppender; dashboardUrl: string; now?: () => Date }

export async function checkOne(m: UptimeMonitor, f: typeof fetch): Promise<{ ok: boolean; status: number; ms: number }> {
  const t0 = Date.now();
  try {
    const res = await f(m.url, { redirect: 'follow', signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'NazarUptime/1.0' } });
    let ok = res.status === m.expectStatus;
    if (ok && m.keyword) ok = (await res.text()).slice(0, 1_000_000).includes(m.keyword);
    else await res.body?.cancel();
    return { ok, status: res.status, ms: Date.now() - t0 };
  } catch {
    return { ok: false, status: 0, ms: Date.now() - t0 };
  }
}

// Runs from a cron trigger every minute. Alerts on the transition to down (two failures in a row)
// and on recovery, not on every failed check.
export async function runUptimeChecks(deps: UptimeDeps): Promise<{ checked: number; alerts: number }> {
  const f = deps.fetch ?? fetch;
  const monitors = await deps.state.listAllUptimeMonitors();
  const now = (deps.now ?? (() => new Date()))().toISOString();
  let alerts = 0;
  const rows = await Promise.all(monitors.map(async (m) => {
    const r = await checkOne(m, f);
    const after = await deps.state.recordUptimeResult(m.orgId, m.id, r.ok);
    if (after && after.lastStatus !== m.lastStatus && (after.lastStatus === 'down' || (m.lastStatus === 'down' && after.lastStatus === 'up'))) {
      alerts++;
      await dispatch({
        trigger: 'uptime_down', orgId: m.orgId, projectId: '', level: 'error',
        title: after.lastStatus === 'down' ? `${m.name} is down` : `${m.name} recovered`,
        lines: [m.url, r.status ? `HTTP ${r.status} in ${r.ms} ms` : `No response after ${r.ms} ms`],
        url: `${deps.dashboardUrl.replace(/\/$/, '')}/uptime`
      }, deps);
    }
    return { org_id: m.orgId, monitor_id: m.id, ts: now, ok: r.ok ? 1 : 0, status: r.status, ms: r.ms };
  }));
  await deps.events.appendUptime(rows);
  return { checked: monitors.length, alerts };
}
