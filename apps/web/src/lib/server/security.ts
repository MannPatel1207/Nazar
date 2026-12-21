import { createHash, timingSafeEqual } from 'node:crypto';
import { sha256Hex } from '../../../../../packages/stores/src/index.ts';
import type { Scope, TokenAuth } from '../../../../../packages/stores/src/index.ts';
import { getDeps } from './deps.ts';
import { env } from './env.ts';
import { HttpError } from './context.ts';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export const isMutating = (method: string) => MUTATING.has(method.toUpperCase());

// CSRF: a cookie-authenticated write must come from a page on this host. Browsers always send
// Origin on cross-site POST/PUT/PATCH/DELETE (fetch and forms), so a missing or foreign Origin
// is rejected. Bearer-token routes skip this (no ambient credentials).
export function checkSameOrigin(req: Request): void {
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? new URL(req.url).host;
  if (!origin) {
    if (req.headers.get('sec-fetch-site') === 'same-origin') return;
    throw new HttpError(403, 'csrf_origin_missing');
  }
  let o: URL;
  try { o = new URL(origin); } catch { throw new HttpError(403, 'csrf_origin_invalid'); }
  if (o.host !== host) throw new HttpError(403, 'csrf_origin_mismatch');
}

// Constant-time comparison (hashing first makes lengths equal, so length is not leaked either).
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

export function requireInternalSecret(req: Request): void {
  const secret = env.internalSecret;
  const auth = req.headers.get('authorization') ?? '';
  if (!secret || secret.length < 16 || !safeEqual(auth, `Bearer ${secret}`)) throw new HttpError(401, 'unauthorized');
}

// API tokens (nz_tok_…) for the CLI, CI and AI clients. Only the sha256 is stored.
export async function requireApiToken(req: Request, scope: Scope): Promise<TokenAuth> {
  const m = /^Bearer\s+(nz_tok_[A-Za-z0-9_-]{16,128})$/.exec(req.headers.get('authorization') ?? '');
  if (!m) throw new HttpError(401, 'missing_token');
  const { state } = await getDeps();
  const auth = await state.lookupToken(await sha256Hex(m[1]));
  if (!auth) throw new HttpError(401, 'invalid_token');
  if (!auth.scopes.includes(scope)) throw new HttpError(403, 'missing_scope');
  return auth;
}
