'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client/api.ts';

interface Conn { id: string; name: string; url: string; tokenHint: string; allowedTools: string[]; enabled: boolean; addedBy: string }

export function McpServers({ connections, isAdmin }: { connections: Conn[]; isAdmin: boolean }) {
  const router = useRouter();
  const [f, setF] = useState({ name: '', url: 'https://', token: '', tools: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function add(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api('/api/connections', { method: 'POST', body: { name: f.name, url: f.url, token: f.token || null, allowedTools: f.tools.split(/[\s,]+/).filter(Boolean) } });
      setF({ name: '', url: 'https://', token: '', tools: '' });
      router.refresh();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  async function remove(id: string, name: string) {
    if (!confirm(`Remove ${name}? Ask Nazar will stop using it.`)) return;
    try { await api(`/api/connections/${id}`, { method: 'DELETE' }); router.refresh(); } catch (e) { setErr((e as Error).message); }
  }
  return (
    <div className="col g16">
      {connections.length === 0 ? <div className="card"><span className="muted">No MCP servers connected yet. Ask Nazar only uses your Nazar data until you add one.</span></div> : (
        <div className="grid-cards">
          {connections.map((c) => (
            <div key={c.id} className="card" style={{ padding: 16 }}>
              <div className="row center" style={{ gap: 12, flexWrap: 'nowrap' }}>
                <div style={{ width: 40, height: 40, borderRadius: 10, background: 'var(--card-2)', border: '1px solid var(--line-3)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 13, flex: '0 0 auto' }}>
                  {c.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="col grow"><span style={{ fontWeight: 600, fontSize: 15 }} className="wrap-any">{c.name}</span><span className="small muted wrap-any">{c.url}</span></div>
                <span className={`pill ${c.enabled ? 'green' : 'grey'}`}>{c.enabled ? 'Connected' : 'Off'}</span>
              </div>
              <div className="col g8" style={{ borderTop: '1px solid var(--line-2)', paddingTop: 10 }}>
                <span className="small muted">Allowed tools</span>
                <div className="row tight">{c.allowedTools.length ? c.allowedTools.map((t) => <span key={t} className="chip mono">{t}</span>) : <span className="small text2">All read-only tools the server lists</span>}</div>
                <span className="small muted2">Token {c.tokenHint || 'none'} · added by {c.addedBy}</span>
              </div>
              {isAdmin ? <button className="btn" onClick={() => remove(c.id, c.name)}>Disconnect</button> : null}
            </div>
          ))}
        </div>
      )}
      {isAdmin ? (
        <form className="card dashed" style={{ maxWidth: 760 }} onSubmit={add}>
          <h2 className="h2">Add a custom MCP server</h2>
          <span className="small muted" style={{ fontSize: 13 }}>Any remote MCP server over HTTPS. The token is encrypted and never shown again; only its last 4 characters are kept visible.</span>
          <div className="row tight">
            <label className="field" style={{ flex: '1 1 200px' }}>Name<input className="input" required maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Orders DB (read-only)" /></label>
            <label className="field" style={{ flex: '2 1 300px' }}>Server URL<input className="input" type="url" required pattern="https://.*" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></label>
          </div>
          <div className="row tight">
            <label className="field" style={{ flex: '1 1 240px' }}>Bearer token (optional)<input className="input" type="password" autoComplete="off" maxLength={4096} value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} /></label>
            <label className="field" style={{ flex: '1 1 240px' }}>Allowed tools (comma separated, empty = all read-only)<input className="input mono" value={f.tools} onChange={(e) => setF({ ...f, tools: e.target.value })} placeholder="list_commits, get_file" /></label>
          </div>
          <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={busy}>{busy ? 'Adding…' : 'Add server'}</button>
          {err ? <div className="notice err" role="alert">{err}</div> : null}
        </form>
      ) : <span className="small muted">Only org owners and admins can add MCP servers.</span>}
    </div>
  );
}
