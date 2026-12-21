'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { authClient } from '@/lib/client/auth-client.ts';

export function SignInForm({ next, providers, local }: { next: string; providers: { google: boolean; github: boolean }; local: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [stage, setStage] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr('');
    const r = await authClient.emailOtp.sendVerificationOtp({ email: email.trim(), type: 'sign-in' });
    setBusy(false);
    if (r.error) { setErr(r.error.message ?? 'Could not send the code.'); return; }
    setStage('code');
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr('');
    const r = await authClient.signIn.emailOtp({ email: email.trim(), otp: otp.trim() });
    setBusy(false);
    if (r.error) { setErr(r.error.message ?? 'That code did not work.'); return; }
    router.push(next);
    router.refresh();
  }
  const social = async (provider: 'google' | 'github') => {
    setErr('');
    const r = await authClient.signIn.social({ provider, callbackURL: next });
    if (r?.error) setErr(r.error.message ?? 'Sign-in failed.');
  };

  return (
    <div className="col g14">
      {stage === 'email' ? (
        <form className="col g12" onSubmit={sendCode}>
          <label className="field">Work email
            <input className="input" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.in" />
          </label>
          <button className="btn primary" disabled={busy || !email}>{busy ? 'Sending…' : 'Email me a sign-in code'}</button>
        </form>
      ) : (
        <form className="col g12" onSubmit={verify}>
          <span className="text2" style={{ fontSize: 14 }}>We sent a 6-digit code to <b>{email}</b>.</span>
          {local ? <div className="notice">Local mode: the code is printed in the terminal running <code>npm run dev</code>.</div> : null}
          <label className="field">Code
            <input className="input mono" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value)} />
          </label>
          <button className="btn primary" disabled={busy || otp.length !== 6}>{busy ? 'Checking…' : 'Sign in'}</button>
          <button type="button" className="btn sm" onClick={() => { setStage('email'); setOtp(''); }}>Use another email</button>
        </form>
      )}
      {providers.google || providers.github ? (
        <>
          <div className="row center tight muted small"><hr className="sep grow" />or<hr className="sep grow" /></div>
          {providers.google ? <button type="button" className="btn" onClick={() => social('google')}>Continue with Google</button> : null}
          {providers.github ? <button type="button" className="btn" onClick={() => social('github')}>Continue with GitHub</button> : null}
        </>
      ) : null}
      {err ? <div className="notice err" role="alert">{err}</div> : null}
    </div>
  );
}
