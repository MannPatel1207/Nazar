'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client/api.ts';
import { timeAgo } from '@/lib/format.ts';

const SCOPES = ['issues:read', 'issues:write', 'releases:read', 'metrics:read', 'debug-files:write'];
interface Tok { id: string; name: string; scopes: string[]; lastUsedAt: string | null; expiresAt: string | null; createdAt: string; userName: string }

export function ApiTokens({ tokens }: { tokens: Tok[] }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['issues:read', 'releases:read']);
  const [days, setDays] = useState('90');
  const [fresh, setFresh] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function create(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(''); setFresh(null);
    try {
      const r = await api<{ token: string }>('/api/tokens', { method: 'POST', body: { name, scopes, expiresInDays: days === 'never' ? null : Number(days) } });
      setFresh(r.token); setName('');
      router.refresh();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  async function revoke(id: string, n: string) {
    if (!confirm(`Revoke ${n}? Anything using it stops working immediately.`)) return;
    try { await api(`/api/tokens/${id}`, { method: 'DELETE' }); router.refresh(); } catch (e) { setErr((e as Error).message); }
  }
  return (
    <>
      <section className="card table">
        <div className="card-pad"><h2 className="h2">API tokens</h2></div>
        {tokens.length === 0 ? <div className="empty">No tokens yet.</div> : (
          <table className="t" style={{ minWidth: 760 }}>
            <thead><tr><th scope="col">Name</th><th scope="col">Created by</th><th scope="col">Scopes</th><th scope="col">Last used</th><th scope="col">Expires</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t.id}>
                  <td style={{ fontWeight: 600 }} className="wrap-any">{t.name}</td>
                  <td>{t.userName}</td>
                  <td><div className="row tight">{t.scopes.map((s) => <span key={s} className={`chip${s.endsWith(':write') ? ' w' : ''}`}>{s}</span>)}</div></td>
                  <td className="text2">{timeAgo(t.lastUsedAt)}</td>
                  <td className="text2">{t.expiresAt ? new Date(t.expiresAt).toLocaleDateString('en-IN') : 'never'}</td>
                  <td><button className="btn sm danger" onClick={() => revoke(t.id, t.name)}>Revoke</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <form className="card dashed" style={{ maxWidth: 760 }} onSubmit={create}>
        <h2 className="h2">Create a token</h2>
        <span className="small muted" style={{ fontSize: 13 }}>For AI clients, the CLI and CI (source-map upload needs debug-files:write). The token is shown once.</span>
        <div className="row tight">
          <label className="field" style={{ flex: '2 1 260px' }}>Name<input className="input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Desktop · Aditi" /></label>
          <label className="field" style={{ flex: '1 1 140px' }}>Expires<select className="select input" value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="30">30 days</option><option value="90">90 days</option><option value="365">1 year</option><option value="never">Never</option></select></label>
        </div>
        <div className="row tight">
          {SCOPES.map((s) => (
            <label key={s} className="check"><input type="checkbox" checked={scopes.includes(s)} onChange={() => setScopes((x) => x.includes(s) ? x.filter((y) => y !== s) : [...x, s])} /><span className="mono small">{s}</span></label>
          ))}
        </div>
        <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={busy || !name || scopes.length === 0}>{busy ? 'Creating…' : 'Create token'}</button>
        {fresh ? (
          <div className="col g8" role="status">
            <span className="small amber">Copy it now. It will not be shown again.</span>
            <code className="secret-once">{fresh}</code>
            <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => navigator.clipboard?.writeText(fresh)}>Copy</button>
          </div>
        ) : null}
        {err ? <div className="notice err" role="alert">{err}</div> : null}
      </form>
    </>
  );
}
