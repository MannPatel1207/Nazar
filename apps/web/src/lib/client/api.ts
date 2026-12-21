'use client';
// Same-origin JSON calls to the dashboard API. Browsers attach Origin on non-GET requests, which
// the server checks (CSRF).
export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message?: string) { super(message ?? code); this.status = status; this.code = code; }
}

const FRIENDLY: Record<string, string> = {
  forbidden: 'Only org owners and admins can do this.',
  unauthenticated: 'Your session ended. Sign in again.',
  invalid_input: 'Some fields are not valid.',
  rate_limited: 'Too many requests. Wait a minute and try again.',
  ai_disabled: 'AI is off for this organization.',
  cap_reached: 'This month’s AI spend cap is reached.',
  not_found: 'Not found.'
};

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin'
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = String(data.error ?? res.status);
    const issues = Array.isArray(data.issues) ? (data.issues as { path: string; message: string }[]).map((i) => `${i.path ? i.path + ': ' : ''}${i.message}`).join('; ') : '';
    throw new ApiError(res.status, code, (data.message as string) || issues || FRIENDLY[code] || `Request failed (${res.status})`);
  }
  return data as T;
}
