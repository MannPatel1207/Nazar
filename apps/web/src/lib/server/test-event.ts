// "Send test event" on onboarding: a real envelope through the real ingest endpoint, so it proves
// the key, the endpoint and the pipeline all work. Local mode calls the in-process handler.

import { randomUUID } from 'node:crypto';
import { getDeps } from './deps.ts';
import { appUrl, env } from './env.ts';
import { HttpError, type OrgContext } from './context.ts';

const PLATFORM: Record<string, string> = { 'react-native': 'react-native', android: 'android', ios: 'ios', web: 'web', nextjs: 'web', node: 'node', flutter: 'flutter' };

export function testEnvelope(platform: string, now = new Date()) {
  const ts = now.toISOString();
  return {
    v: 1, sdk: { name: 'nazar.dashboard-test', version: '1.0.0' }, sentAt: ts,
    items: [{
      type: 'error', id: randomUUID(), ts, level: 'error', handled: true,
      exception: {
        type: 'NazarTestError', value: 'This is a test event sent from the Nazar dashboard',
        frames: [
          { fn: 'sendTestEvent', file: 'app:///nazar-test.js', line: 1, col: 42, inApp: true },
          { fn: 'onPress', file: 'app:///nazar-test.js', line: 7, col: 3, inApp: true }
        ]
      },
      platform: PLATFORM[platform] ?? 'other', environment: 'test',
      release: { version: '0.0.0-test' },
      device: { os: 'test', model: 'Dashboard' },
      screen: 'Onboarding',
      breadcrumbs: [{ t: ts, k: 'app', m: 'Test event requested from the dashboard' }]
    }]
  };
}

export async function sendTestEvent(ctx: OrgContext, projectId: string): Promise<{ status: number; body: unknown }> {
  const d = await getDeps();
  const project = (await d.state.listProjects(ctx.orgId)).find((p) => p.id === projectId);
  if (!project) throw new HttpError(404, 'not_found');
  const key = (await d.state.listKeys(ctx.orgId, projectId)).find((k) => k.active);
  if (!key) throw new HttpError(409, 'no_active_key', 'This project has no active ingest key.');

  const base = d.inline ? appUrl() : env.ingestUrl;
  if (!base) throw new HttpError(503, 'ingest_not_configured', 'INGEST_URL is not set.');
  const req = new Request(`${base}/api/${encodeURIComponent(projectId)}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-key': key.publicKey, ...(key.allowedBundleIds[0] ? { 'x-app-bundle': key.allowedBundleIds[0] } : {}) },
    body: JSON.stringify(testEnvelope(project.platform))
  });
  const res = d.inline ? await d.inline.ingest(req) : await fetch(req, { signal: AbortSignal.timeout(10_000) });
  const body = await res.json().catch(() => null);
  await d.state.audit(ctx.orgId, ctx.userId, 'project.test_event', projectId, { status: res.status });
  return { status: res.status, body };
}
