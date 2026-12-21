// Fixed-window rate limit kept in process memory. Good enough for one Vercel instance or local
// mode; production with several instances should move this to Upstash Redis (ADR 0002).

const KEY = Symbol.for('nazar.web.ratelimit');
type G = typeof globalThis & { [KEY]?: Map<string, { n: number; reset: number }> };

export function rateLimit(key: string, max: number, windowMs: number, now = Date.now()): { ok: boolean; retryAfter: number } {
  const g = globalThis as G;
  const m = (g[KEY] ??= new Map());
  if (m.size > 10_000) for (const [k, v] of m) if (v.reset <= now) m.delete(k);
  const e = m.get(key);
  if (!e || e.reset <= now) { m.set(key, { n: 1, reset: now + windowMs }); return { ok: true, retryAfter: 0 }; }
  e.n++;
  return e.n <= max ? { ok: true, retryAfter: 0 } : { ok: false, retryAfter: Math.ceil((e.reset - now) / 1000) };
}
