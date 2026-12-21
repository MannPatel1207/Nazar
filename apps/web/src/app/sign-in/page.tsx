import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Logo } from '@/components/icons.tsx';
import { SignInForm } from './SignInForm.tsx';
import { resolveContext } from '@/lib/server/context.ts';
import { isLocalMode } from '@/lib/server/env.ts';
import type { SearchParams } from '@/lib/server/page.ts';
import { sp1 } from '@/lib/server/page.ts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign in' };

// Only same-site relative paths, never "//host" (open redirect).
const safeNext = (v?: string) => (v && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') ? v : '/');

export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  const next = safeNext(sp1((await searchParams).next));
  const r = await resolveContext(await headers());
  if (r.kind === 'ok') redirect(next);
  if (r.kind === 'no-org') redirect('/welcome');
  const providers = {
    google: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    github: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET)
  };
  return (
    <div className="auth-wrap">
      <div className="card auth-card" style={{ gap: 18, padding: 26 }}>
        <div className="brand" style={{ padding: 0 }}><Logo /><span>Nazar</span></div>
        <div className="col">
          <h1 className="h1 sm">Sign in</h1>
          <span className="sub">Crashes, errors and uptime for your apps.</span>
        </div>
        <SignInForm next={next} providers={providers} local={isLocalMode()} />
      </div>
    </div>
  );
}
