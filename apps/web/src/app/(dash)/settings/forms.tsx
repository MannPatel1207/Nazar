'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client/api.ts';
import { fmtInr, timeAgo } from '@/lib/format.ts';

function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  async function run(fn: () => Promise<unknown>, done?: string) {
    setBusy(true); setErr(''); setOk('');
    try { await fn(); if (done) setOk(done); router.refresh(); return true; }
    catch (e) { setErr((e as Error).message); return false; }
    finally { setBusy(false); }
  }
  const status = <>{err ? <div className="notice err" role="alert">{err}</div> : null}{ok ? <div className="notice" role="status">{ok}</div> : null}</>;
  return { busy, run, status };
}

// ---------- members ----------
interface Member { memberId: string; userId: string; name: string; email: string; role: string; createdAt: string }
interface Invite { id: string; email: string; role: string; expiresAt: string }

export function Members({ members, invitations, me, myRole }: { members: Member[]; invitations: Invite[]; me: string; myRole: string }) {
  const a = useAction();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('member');
  const [link, setLink] = useState('');
  const admin = myRole !== 'member';
  return (
    <>
      <section className="card table">
        <div className="card-pad"><h2 className="h2">Members</h2></div>
        <table className="t" style={{ minWidth: 640 }}>
          <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Joined</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{members.map((m) => (
            <tr key={m.memberId}>
              <td style={{ fontWeight: 600 }}>{m.name}{m.userId === me ? <span className="muted small"> (you)</span> : null}</td>
              <td className="text2 wrap-any">{m.email}</td>
              <td>{admin && m.userId !== me && (myRole === 'owner' || m.role !== 'owner') ? (
                <select className="select input" style={{ minHeight: 36, width: 'auto', fontSize: 13 }} value={m.role} disabled={a.busy}
                  onChange={(e) => a.run(() => api(`/api/members/${m.memberId}`, { method: 'PATCH', body: { role: e.target.value } }), 'Role updated')}>
                  <option value="member">Member</option><option value="admin">Admin</option>{myRole === 'owner' ? <option value="owner">Owner</option> : null}
                </select>) : <span style={{ textTransform: 'capitalize' }}>{m.role}</span>}</td>
              <td className="text2">{timeAgo(m.createdAt)}</td>
              <td>{admin && m.userId !== me && (myRole === 'owner' || m.role !== 'owner') ? (
                <button className="btn sm danger" disabled={a.busy} onClick={() => confirm(`Remove ${m.name} from the organization?`) && a.run(() => api(`/api/members/${m.memberId}`, { method: 'DELETE' }), 'Member removed')}>Remove</button>) : null}</td>
            </tr>
          ))}</tbody>
        </table>
      </section>
      {admin ? (
        <form className="card dashed" style={{ maxWidth: 760 }} onSubmit={async (e) => {
          e.preventDefault();
          await a.run(async () => { const r = await api<{ invitation: { url: string } }>('/api/members/invite', { method: 'POST', body: { email, role } }); setLink(r.invitation.url); setEmail(''); }, 'Invitation sent');
        }}>
          <h2 className="h2">Invite someone</h2>
          <div className="row tight" style={{ alignItems: 'flex-end' }}>
            <label className="field" style={{ flex: '2 1 260px' }}>Email<input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            <label className="field" style={{ flex: '1 1 140px' }}>Role<select className="select input" value={role} onChange={(e) => setRole(e.target.value)}><option value="member">Member</option><option value="admin">Admin</option></select></label>
            <button className="btn primary" disabled={a.busy}>Send invitation</button>
          </div>
          <span className="small muted">Members can view, resolve, assign and ask. Admins also manage settings, keys, alerts, tokens and connections.</span>
          {link ? <div className="notice wrap-any">Invitation link (also emailed): <span className="mono">{link}</span></div> : null}
          {invitations.length ? <div className="col g8"><span className="small muted">Pending</span>{invitations.map((i) => <div key={i.id} className="kv"><span>{i.email} · {i.role}</span><span className="muted">expires {new Date(i.expiresAt).toLocaleDateString('en-IN')}</span></div>)}</div> : null}
          {a.status}
        </form>
      ) : a.status}
    </>
  );
}

// ---------- projects & keys ----------
interface Key { publicKey: string; active: boolean; allowedOrigins: string[]; allowedBundleIds: string[]; retentionDays: number; createdAt: string }
interface Proj { id: string; name: string; platform: string; keys: Key[] }

function KeyEditor({ k, isAdmin }: { k: Key; isAdmin: boolean }) {
  const a = useAction();
  const [origins, setOrigins] = useState(k.allowedOrigins.join('\n'));
  const [bundles, setBundles] = useState(k.allowedBundleIds.join('\n'));
  const list = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  return (
    <div className="inset col g10">
      <div className="row between center">
        <span className="mono wrap-any" style={{ fontSize: 13 }}>{k.publicKey}</span>
        <span className={`pill ${k.active ? 'green' : 'grey'}`}>{k.active ? 'Active' : 'Deactivated'}</span>
      </div>
      <div className="row tight">
        <label className="field" style={{ flex: '1 1 240px' }}>Allowed web origins (one per line, empty = any)
          <textarea className="textarea mono" style={{ fontSize: 13 }} disabled={!isAdmin} value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="https://shop.example.in" /></label>
        <label className="field" style={{ flex: '1 1 240px' }}>Allowed app ids (one per line, empty = any)
          <textarea className="textarea mono" style={{ fontSize: 13 }} disabled={!isAdmin} value={bundles} onChange={(e) => setBundles(e.target.value)} placeholder="in.example.customer" /></label>
      </div>
      <span className="small muted">Retention {k.retentionDays} days · created {timeAgo(k.createdAt)}</span>
      {isAdmin ? (
        <div className="row tight">
          <button className="btn sm primary" disabled={a.busy} onClick={() => a.run(() => api('/api/keys', { method: 'PATCH', body: { publicKey: k.publicKey, allowedOrigins: list(origins), allowedBundleIds: list(bundles) } }), 'Saved')}>Save allowlists</button>
          <button className={`btn sm${k.active ? ' danger' : ''}`} disabled={a.busy} onClick={() => (!k.active || confirm('Deactivate this key? Apps using it stop sending events.')) && a.run(() => api('/api/keys', { method: 'PATCH', body: { publicKey: k.publicKey, active: !k.active } }), k.active ? 'Key deactivated' : 'Key activated')}>{k.active ? 'Deactivate' : 'Activate'}</button>
        </div>
      ) : null}
      {a.status}
    </div>
  );
}

export function ProjectKeys({ projects, isAdmin }: { projects: Proj[]; isAdmin: boolean }) {
  const a = useAction();
  if (projects.length === 0) return <section className="card"><span className="muted">No projects yet. <a href="/onboarding">Add one</a>.</span></section>;
  return (
    <>
      {projects.map((p) => (
        <section className="card" key={p.id}>
          <div className="card-head">
            <div className="col"><h2 className="h2">{p.name}</h2><span className="small muted">{p.id} · {p.platform}</span></div>
            <div className="row tight">
              <a className="btn sm" href={`/onboarding?project=${p.id}`}>Install snippets</a>
              {isAdmin ? <button className="btn sm" disabled={a.busy} onClick={() => a.run(() => api('/api/keys/rotate', { method: 'POST', body: { projectId: p.id } }), 'New key created. Deactivate the old one once your apps use the new key.')}>Rotate key</button> : null}
            </div>
          </div>
          {p.keys.map((k) => <KeyEditor key={k.publicKey} k={k} isAdmin={isAdmin} />)}
        </section>
      ))}
      {a.status}
    </>
  );
}

// ---------- alerts ----------
interface Channel { id: string; kind: string; name: string; hint: string }
interface Rule { id: string; name: string; trigger: string; minLevel: string; projectIds: string[]; channelIds: string[]; enabled: boolean }
const FIELDS: Record<string, { key: string; label: string; type?: string; ph: string }[]> = {
  slack: [{ key: 'webhookUrl', label: 'Incoming webhook URL', type: 'password', ph: 'https://hooks.slack.com/services/…' }],
  discord: [{ key: 'webhookUrl', label: 'Webhook URL', type: 'password', ph: 'https://discord.com/api/webhooks/…' }],
  telegram: [{ key: 'botToken', label: 'Bot token', type: 'password', ph: '123456:ABC…' }, { key: 'chatId', label: 'Chat id', ph: '-1001234567890' }],
  webhook: [{ key: 'url', label: 'HTTPS URL (signed with x-nazar-signature)', type: 'password', ph: 'https://ops.example.in/nazar' }],
  email: [{ key: 'to', label: 'Email address', ph: 'oncall@example.in' }]
};
const TRIGGER: Record<string, string> = { new_issue: 'New issue', regression: 'Issue regresses after resolve', uptime_down: 'Uptime monitor goes down' };

export function Alerts({ channels, rules, projects, isAdmin }: { channels: Channel[]; rules: Rule[]; projects: { id: string; name: string }[]; isAdmin: boolean }) {
  const a = useAction();
  const [kind, setKind] = useState('slack');
  const [cname, setCname] = useState('');
  const [cfg, setCfg] = useState<Record<string, string>>({});
  const [r, setR] = useState({ name: '', trigger: 'new_issue', minLevel: 'error', projectIds: [] as string[], channelIds: [] as string[] });
  const chName = Object.fromEntries(channels.map((c) => [c.id, `${c.name} (${c.kind})`]));
  const pName = Object.fromEntries(projects.map((p) => [p.id, p.name]));
  return (
    <>
      <section className="card table">
        <div className="card-pad"><h2 className="h2">Alert rules</h2></div>
        {rules.length === 0 ? <div className="empty">No rules. Add a channel, then a rule.</div> : (
          <table className="t" style={{ minWidth: 680 }}>
            <thead><tr><th scope="col">When</th><th scope="col">Projects</th><th scope="col">Notify</th><th scope="col">State</th></tr></thead>
            <tbody>{rules.map((x) => (
              <tr key={x.id}>
                <td><span style={{ fontWeight: 600 }}>{x.name}</span><br /><span className="small muted">{TRIGGER[x.trigger]}{x.trigger !== 'uptime_down' ? ` · ${x.minLevel} and above` : ''}</span></td>
                <td className="text2">{x.projectIds.length ? x.projectIds.map((id) => pName[id] ?? id).join(', ') : 'All projects'}</td>
                <td className="text2">{x.channelIds.map((id) => chName[id] ?? 'deleted channel').join(' · ')}</td>
                <td>{x.enabled ? <span className="chip">On</span> : <span className="chip w">Off</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
      <section className="card">
        <h2 className="h2">Channels</h2>
        {channels.length === 0 ? <span className="muted">No channels yet.</span> : channels.map((c) => (
          <div className="kv" key={c.id}><span><b>{c.name}</b> <span className="muted">· {c.kind}</span></span><span className="mono small muted">{c.hint}</span></div>
        ))}
        <span className="small muted">Webhook URLs and bot tokens are encrypted; only the last 4 characters are shown.</span>
      </section>
      {isAdmin ? (
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <form className="card dashed f1" onSubmit={async (e) => {
            e.preventDefault();
            if (await a.run(() => api('/api/alerts/channels', { method: 'POST', body: { kind, name: cname, ...cfg } }), 'Channel added')) { setCname(''); setCfg({}); }
          }}>
            <h2 className="h2">Add a channel</h2>
            <label className="field">Type<select className="select input" value={kind} onChange={(e) => { setKind(e.target.value); setCfg({}); }}>
              <option value="slack">Slack</option><option value="discord">Discord</option><option value="telegram">Telegram</option><option value="webhook">Webhook</option><option value="email">Email</option></select></label>
            <label className="field">Name<input className="input" required maxLength={80} value={cname} onChange={(e) => setCname(e.target.value)} placeholder="#mobile-oncall" /></label>
            {FIELDS[kind].map((f) => (
              <label key={f.key} className="field">{f.label}<input className="input" required type={f.type ?? 'text'} autoComplete="off" value={cfg[f.key] ?? ''} onChange={(e) => setCfg({ ...cfg, [f.key]: e.target.value })} placeholder={f.ph} /></label>
            ))}
            <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={a.busy}>Add channel</button>
          </form>
          <form className="card dashed f1" onSubmit={async (e) => {
            e.preventDefault();
            if (await a.run(() => api('/api/alerts/rules', { method: 'POST', body: { ...r, enabled: true } }), 'Rule added')) setR({ ...r, name: '' });
          }}>
            <h2 className="h2">New rule</h2>
            <label className="field">Name<input className="input" required maxLength={80} value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} placeholder="New fatal issue" /></label>
            <div className="row tight">
              <label className="field grow">When<select className="select input" value={r.trigger} onChange={(e) => setR({ ...r, trigger: e.target.value })}>
                {Object.entries(TRIGGER).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label className="field grow">Minimum level<select className="select input" value={r.minLevel} disabled={r.trigger === 'uptime_down'} onChange={(e) => setR({ ...r, minLevel: e.target.value })}>
                <option value="info">Info</option><option value="warning">Warning</option><option value="error">Error</option><option value="fatal">Fatal</option></select></label>
            </div>
            <fieldset className="col g8" style={{ border: 0, padding: 0, margin: 0 }}><legend className="small muted">Projects (none = all)</legend>
              <div className="row tight">{projects.map((p) => <label key={p.id} className="check"><input type="checkbox" checked={r.projectIds.includes(p.id)} onChange={() => setR({ ...r, projectIds: r.projectIds.includes(p.id) ? r.projectIds.filter((x) => x !== p.id) : [...r.projectIds, p.id] })} />{p.name}</label>)}</div>
            </fieldset>
            <fieldset className="col g8" style={{ border: 0, padding: 0, margin: 0 }}><legend className="small muted">Notify</legend>
              <div className="row tight">{channels.length === 0 ? <span className="small muted">Add a channel first.</span> : channels.map((c) => <label key={c.id} className="check"><input type="checkbox" checked={r.channelIds.includes(c.id)} onChange={() => setR({ ...r, channelIds: r.channelIds.includes(c.id) ? r.channelIds.filter((x) => x !== c.id) : [...r.channelIds, c.id] })} />{c.name}</label>)}</div>
            </fieldset>
            <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={a.busy || r.channelIds.length === 0}>Add rule</button>
          </form>
        </div>
      ) : <span className="small muted">Only owners and admins can change alerts.</span>}
      {a.status}
      <span className="small muted">Editing and deleting rules and channels needs store methods that do not exist yet (see README).</span>
    </>
  );
}

// ---------- AI ----------
export function AiSettings({ isAdmin, enabled, cap, spend, month }: { isAdmin: boolean; enabled: boolean; cap: number; spend: number; month: string }) {
  const a = useAction();
  const [capInput, setCapInput] = useState(String(cap));
  return (
    <section className="card">
      <div className="row between center">
        <div className="col"><span style={{ fontSize: 14, fontWeight: 600 }}>Ask Nazar and AI triage</span>
          <span className="muted" style={{ fontSize: 13, maxWidth: 560 }}>Off by default. When on, questions and the issue data needed to answer them are sent to Anthropic. Crash text is fenced as untrusted. Changes are audited.</span></div>
        <button type="button" role="switch" aria-checked={enabled} aria-label="AI features" className="switch" disabled={!isAdmin || a.busy}
          onClick={() => a.run(() => api('/api/settings', { method: 'PATCH', body: { aiEnabled: !enabled } }), enabled ? 'AI turned off' : 'AI turned on')}><span /></button>
      </div>
      <hr className="sep" />
      <div className="col g8">
        <div className="kv"><span>Spend in {month}</span><span>{fmtInr(spend)} of {fmtInr(cap, 0)}</span></div>
        <div className="track lg"><div className="fill" style={{ width: `${cap ? Math.min(100, (spend / cap) * 100) : 0}%`, background: cap && spend / cap > 0.85 ? 'var(--amber)' : undefined }} /></div>
        <span className="small muted">AI stops answering for the rest of the month when the cap is reached.</span>
      </div>
      {isAdmin ? (
        <form className="row tight" style={{ alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); void a.run(() => api('/api/settings', { method: 'PATCH', body: { aiMonthlyCapInr: Number(capInput) } }), 'Cap saved'); }}>
          <label className="field">Monthly cap (₹)<input className="input" type="number" min={0} max={1000000} step={1} value={capInput} onChange={(e) => setCapInput(e.target.value)} style={{ width: 180 }} /></label>
          <button className="btn" disabled={a.busy}>Save cap</button>
        </form>
      ) : <span className="small muted">Only owners and admins can change AI settings.</span>}
      {a.status}
    </section>
  );
}
