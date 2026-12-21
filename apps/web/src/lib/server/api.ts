// Route handler wrapper: session + active org, role check, CSRF origin check, JSON errors.

import { ZodError, type ZodType } from 'zod';
import { HttpError, requireApiContext, type OrgContext } from './context.ts';
import { checkSameOrigin, isMutating } from './security.ts';
import { log } from './log.ts';

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return json({ error: e.code, message: e.message !== e.code ? e.message : undefined }, e.status);
  if (e instanceof ZodError) return json({ error: 'invalid_input', issues: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }, 400);
  log('unhandled api error', { error: String(e), stack: e instanceof Error ? e.stack?.split('\n').slice(0, 4).join(' | ') : undefined });
  return json({ error: 'internal' }, 500);
}

type Params = Record<string, string | string[]>;
export type RouteContext<P extends Params = Params> = { params: Promise<P> };

export interface RouteOptions {
  // Who may call this method. 'member' = any member of the active org; 'admin' = owner or admin.
  role: 'member' | 'admin';
}

export function orgRoute<P extends Params = Params>(
  opts: RouteOptions,
  fn: (ctx: OrgContext, req: Request, params: P) => Promise<Response>
) {
  return async (req: Request, rc: RouteContext<P>): Promise<Response> => {
    try {
      if (isMutating(req.method)) checkSameOrigin(req);
      const ctx = await requireApiContext(req);
      if (opts.role === 'admin' && !ctx.isAdmin) throw new HttpError(403, 'forbidden', 'Only org owners and admins can do this.');
      return await fn(ctx, req, (await rc?.params) ?? ({} as P));
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export async function readJson<T>(req: Request, schema: ZodType<T>, maxBytes = 64 * 1024): Promise<T> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > maxBytes) throw new HttpError(413, 'too_large');
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large');
  let raw: unknown;
  try { raw = text ? JSON.parse(text) : {}; } catch { throw new HttpError(400, 'invalid_json'); }
  return schema.parse(raw);
}

export function notFound(): never { throw new HttpError(404, 'not_found'); }
