// Test harness: local mode in a temp directory, real Better Auth sign-in through email OTP.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const BASE = 'http://localhost:3000';
export const INTERNAL = 'test-internal-secret-0123456789abcdef';

let dir = '';
export function setupEnv(): void {
  dir = mkdtempSync(path.join(tmpdir(), 'nazar-web-test-'));
  delete process.env.DATABASE_URL;
  process.env.NAZAR_DATA_DIR = dir;
  process.env.NAZAR_QUIET = '1';
  process.env.INTERNAL_SECRET = INTERNAL;
  process.env.APP_URL = BASE;
  process.env.NAZAR_REPO_ROOT = path.resolve(process.cwd(), '../..');
}

export async function teardown(): Promise<void> {
  const { resetDepsForTests } = await import('../src/lib/server/deps.ts');
  const { resetAuthForTests } = await import('../src/lib/server/auth.ts');
  resetAuthForTests();
  await resetDepsForTests();
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold files briefly */ }
}

function cookieFrom(res: Response): string {
  const raw = res.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(';')[0]).join('; ');
}

export async function signIn(email: string): Promise<string> {
  const { getAuth, lastOtpFor } = await import('../src/lib/server/auth.ts');
  const auth = await getAuth();
  await auth.api.sendVerificationOTP({ body: { email, type: 'sign-in' } });
  const otp = lastOtpFor(email);
  if (!otp) throw new Error('no otp captured');
  const res = await auth.api.signInEmailOTP({ body: { email, otp }, asResponse: true });
  if (!res.ok) throw new Error('sign-in failed ' + res.status + ' ' + (await res.text()));
  return cookieFrom(res);
}

export async function createOrg(cookie: string, name: string): Promise<string> {
  const { getAuth } = await import('../src/lib/server/auth.ts');
  const auth = await getAuth();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Math.random().toString(36).slice(2, 7);
  const org = await auth.api.createOrganization({ body: { name, slug }, headers: new Headers({ cookie }) });
  if (!org) throw new Error('org not created');
  return org.id;
}

// A user in a fresh org, signed in, with that org active.
export async function userWithOrg(email: string, orgName: string): Promise<{ cookie: string; orgId: string }> {
  const cookie = await signIn(email);
  const orgId = await createOrg(cookie, orgName);
  return { cookie, orgId };
}

export function req(method: string, pathname: string, o: { cookie?: string; body?: unknown; origin?: string | null; headers?: Record<string, string>; raw?: BodyInit } = {}): Request {
  const headers = new Headers(o.headers ?? {});
  headers.set('host', 'localhost:3000');
  if (o.cookie) headers.set('cookie', o.cookie);
  if (o.origin !== null && method !== 'GET') headers.set('origin', o.origin ?? BASE);
  let body: BodyInit | undefined = o.raw;
  if (o.body !== undefined) { body = JSON.stringify(o.body); headers.set('content-type', 'application/json'); }
  return new Request(BASE + pathname, { method, headers, body });
}

export const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
