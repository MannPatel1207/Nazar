'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client/api.ts';

export function UptimeForm() {
  const router = useRouter();
  const [f, setF] = useState({ name: '', url: 'https://', expectStatus: '200', keyword: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api('/api/uptime', { method: 'POST', body: { name: f.name, url: f.url, expectStatus: Number(f.expectStatus), keyword: f.keyword || null } });
      setF({ name: '', url: 'https://', expectStatus: '200', keyword: '' });
      router.refresh();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  return (
    <form className="card dashed" onSubmit={submit} style={{ maxWidth: 760 }}>
      <h2 className="h2">Add a monitor</h2>
      <div className="row tight">
        <label className="field" style={{ flex: '1 1 200px' }}>Name<input className="input" required maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Orders API" /></label>
        <label className="field" style={{ flex: '2 1 300px' }}>HTTPS URL<input className="input" type="url" required pattern="https://.*" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></label>
      </div>
      <div className="row tight">
        <label className="field" style={{ flex: '0 1 140px' }}>Expected status<input className="input" type="number" min={100} max={599} value={f.expectStatus} onChange={(e) => setF({ ...f, expectStatus: e.target.value })} /></label>
        <label className="field" style={{ flex: '1 1 240px' }}>Must contain (optional)<input className="input" maxLength={200} value={f.keyword} onChange={(e) => setF({ ...f, keyword: e.target.value })} /></label>
      </div>
      <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={busy}>{busy ? 'Adding…' : 'Add monitor'}</button>
      {err ? <div className="notice err" role="alert">{err}</div> : null}
    </form>
  );
}
