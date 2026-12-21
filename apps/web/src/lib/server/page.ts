import { cache } from 'react';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { HttpError, resolveContext, type OrgContext } from './context.ts';

// Session + active org for server components; deduped per request.
export const pageContext = cache(async (): Promise<OrgContext> => {
  const r = await resolveContext(await headers());
  if (r.kind === 'anonymous') redirect('/sign-in');
  if (r.kind === 'no-org') redirect('/welcome');
  return r.ctx;
});

// Turns a 404 HttpError from the data layer into Next's not-found page.
export async function orNotFound<T>(p: Promise<T>): Promise<T> {
  try { return await p; } catch (e) { if (e instanceof HttpError && e.status === 404) notFound(); throw e; }
}

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;
export const sp1 = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
