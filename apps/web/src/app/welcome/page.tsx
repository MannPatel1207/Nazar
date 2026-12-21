import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Logo } from '@/components/icons.tsx';
import { CreateOrgForm } from './CreateOrgForm.tsx';
import { resolveContext } from '@/lib/server/context.ts';
import { sp1, type SearchParams } from '@/lib/server/page.ts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Create your organization' };

export default async function Welcome({ searchParams }: { searchParams: SearchParams }) {
  const r = await resolveContext(await headers());
  if (r.kind === 'anonymous') redirect('/sign-in');
  const wantsNew = sp1((await searchParams).new) === '1';
  if (r.kind === 'ok' && !wantsNew) redirect('/');
  return (
    <div className="auth-wrap">
      <div className="card auth-card" style={{ gap: 18, padding: 26 }}>
        <div className="brand" style={{ padding: 0 }}><Logo /><span>Nazar</span></div>
        <div className="col">
          <h1 className="h1 sm">{wantsNew ? 'New organization' : 'Create your organization'}</h1>
          <span className="sub">Usually your company name. You can invite your team next.</span>
        </div>
        <CreateOrgForm />
        {r.kind === 'ok' ? <a href="/" className="small">Back to {r.ctx.orgName}</a> : null}
      </div>
    </div>
  );
}
