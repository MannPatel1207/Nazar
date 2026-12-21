'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { authClient } from '@/lib/client/auth-client.ts';

export function CreateOrgForm() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr('');
    const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'org';
    const slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;
    const r = await authClient.organization.create({ name: name.trim(), slug });
    if (r.error) { setBusy(false); setErr(r.error.message ?? 'Could not create the organization.'); return; }
    await authClient.organization.setActive({ organizationId: r.data!.id });
    router.push('/onboarding');
    router.refresh();
  }
  return (
    <form className="col g12" onSubmit={submit}>
      <label className="field">Organization name
        <input className="input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Kirana Express" />
      </label>
      <button className="btn primary" disabled={busy || !name.trim()}>{busy ? 'Creating…' : 'Create organization'}</button>
      {err ? <div className="notice err" role="alert">{err}</div> : null}
    </form>
  );
}
