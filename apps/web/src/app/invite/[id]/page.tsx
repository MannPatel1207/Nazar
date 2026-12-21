import { headers } from 'next/headers';
import { Logo } from '@/components/icons.tsx';
import { AcceptInvite } from './AcceptInvite.tsx';
import { resolveContext } from '@/lib/server/context.ts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Invitation' };

export default async function InvitePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await resolveContext(await headers());
  return (
    <div className="auth-wrap">
      <div className="card auth-card" style={{ gap: 18, padding: 26 }}>
        <div className="brand" style={{ padding: 0 }}><Logo /><span>Nazar</span></div>
        <h1 className="h1 sm">Join an organization</h1>
        {r.kind === 'anonymous'
          ? <><span className="sub">Sign in with the email address the invitation was sent to, then open this link again.</span>
              <a className="btn primary" href={`/sign-in?next=${encodeURIComponent('/invite/' + id)}`}>Sign in</a></>
          : <AcceptInvite id={id} />}
      </div>
    </div>
  );
}
