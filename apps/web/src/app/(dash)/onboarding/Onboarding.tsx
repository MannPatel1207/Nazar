'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client/api.ts';

type P = { id: string; name: string; platform: string };
const PLATFORMS: { id: string; name: string; sub: string }[] = [
  { id: 'react-native', name: 'React Native', sub: 'Hermes + OTA' }, { id: 'android', name: 'Android', sub: 'Kotlin' },
  { id: 'ios', name: 'iOS', sub: 'Swift' }, { id: 'nextjs', name: 'Next.js', sub: 'App router' }, { id: 'web', name: 'Web', sub: 'Any framework' },
  { id: 'flutter', name: 'Flutter', sub: 'Dart' }, { id: 'node', name: 'Node', sub: 'Express' }, { id: 'other', name: 'Other', sub: 'HTTP API' }
];

function snippets(pf: string, key: string, ingest: string, projectId: string): [string, string] {
  switch (pf) {
    case 'react-native': return ['yarn add @nazar/react-native && cd ios && pod install', `import { Nazar } from '@nazar/react-native';\n\nNazar.init({\n  key: '${key}',\n  environment: 'production',\n  release: { ota: 'hot-updater' },\n});`];
    case 'android': return ['implementation("dev.nazar:android:1.0.0")', `class App : Application() {\n  override fun onCreate() {\n    super.onCreate()\n    Nazar.init(this) { key = "${key}" }\n  }\n}`];
    case 'ios': return ['.package(url: "https://github.com/nazar-dev/nazar-ios", from: "1.0.0")', `import Nazar\n\nNazar.start(key: "${key}")`];
    case 'nextjs': return ['npm install @nazar/nextjs', `// instrumentation.ts\nimport { Nazar } from '@nazar/nextjs';\n\nexport function register() {\n  Nazar.init({ key: '${key}' });\n}`];
    case 'web': return ['npm install @nazar/browser', `import { Nazar } from '@nazar/browser';\n\nNazar.init({ key: '${key}' });`];
    case 'flutter': return ['flutter pub add nazar_flutter', `await Nazar.init(key: '${key}', appRunner: () => runApp(MyApp()));`];
    case 'node': return ['npm install @nazar/node', `import { Nazar } from '@nazar/node';\n\nNazar.init({ key: '${key}' });\napp.use(Nazar.expressErrorHandler());`];
    default: return ['# No SDK needed: POST the v1 envelope (protocol/v1)', `curl -X POST ${ingest}/api/${projectId}/events \\\n  -H 'content-type: application/json' \\\n  -H 'x-key: ${key}' \\\n  -d '{"v":1,"sdk":{"name":"curl","version":"1"},"sentAt":"…","items":[…]}'`];
  }
}

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="btn xs" onClick={async () => { await navigator.clipboard?.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); }}>{done ? 'Copied' : 'Copy'}</button>;
}

export function Onboarding({ isAdmin, ingestUrl, local, projects, project, publicKey }: {
  isAdmin: boolean; ingestUrl: string; local: boolean; projects: P[]; project: P | null; publicKey: string | null;
}) {
  const router = useRouter();
  const [pf, setPf] = useState(project?.platform && PLATFORMS.some((p) => p.id === project.platform) ? project.platform : 'react-native');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [test, setTest] = useState<{ state: 'idle' | 'sending' | 'waiting' | 'done' | 'failed'; msg?: string; issueId?: string }>({ state: 'idle' });

  async function create(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const r = await api<{ project: P }>('/api/projects', { method: 'POST', body: { name, platform: pf } });
      router.push(`/onboarding?project=${encodeURIComponent(r.project.id)}`);
      router.refresh();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  async function sendTest() {
    if (!project) return;
    setTest({ state: 'sending' });
    try {
      const r = await api<{ status: number; body: unknown }>(`/api/projects/${project.id}/test-event`, { method: 'POST', body: {} });
      if (r.status !== 202) { setTest({ state: 'failed', msg: `Ingest answered ${r.status}: ${JSON.stringify(r.body)}` }); return; }
      setTest({ state: 'waiting' });
      const t0 = Date.now();
      for (let i = 0; i < 30; i++) {
        const l = await api<{ issues: { id: string }[] }>(`/api/issues?project=${encodeURIComponent(project.id)}&q=NazarTestError&limit=1`);
        if (l.issues[0]) { setTest({ state: 'done', issueId: l.issues[0].id, msg: `${((Date.now() - t0) / 1000).toFixed(1)} s after sending` }); return; }
        await new Promise((res) => setTimeout(res, 2000));
      }
      setTest({ state: 'failed', msg: 'The event was accepted but no issue appeared within a minute. Check the jobs Worker.' });
    } catch (e) { setTest({ state: 'failed', msg: (e as Error).message }); }
  }

  const step = !project ? 1 : test.state === 'done' ? 4 : 2;
  const [install, init] = snippets(pf, publicKey ?? 'nz_pub_…', ingestUrl, project?.id ?? 'p_…');
  const stepCls = (n: number) => (n < step ? 'done' : n === step ? 'on' : '');

  return (
    <main className="main" style={{ gap: 22 }}>
      <div className="col g8"><h1 className="h1">Add a project</h1><span className="sub">Most teams see their first event in under 5 minutes.</span></div>
      <ol className="steps">
        {['Name and platform', 'Install the SDK', 'Upload source maps', 'See your first event'].map((s, i) => (
          <li key={s} className={stepCls(i + 1)}><span className="dotn">{i + 1 < step ? '✓' : i + 1}</span><span>{s}</span></li>
        ))}
      </ol>

      <div className="row" style={{ alignItems: 'flex-start', gap: 18 }}>
        <div className="col f2" style={{ gap: 18 }}>
          <section className="card">
            <h2 className="h2">Pick your platform</h2>
            <div className="grid-pf">
              {PLATFORMS.map((p) => <button key={p.id} type="button" className={`pf${pf === p.id ? ' on' : ''}`} onClick={() => setPf(p.id)}><b>{p.name}</b><span className="small muted">{p.sub}</span></button>)}
            </div>
            {!project ? (
              isAdmin ? (
                <form className="row tight" onSubmit={create} style={{ alignItems: 'flex-end' }}>
                  <label className="field" style={{ flex: '1 1 260px' }}>Project name<input className="input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer app" /></label>
                  <button className="btn primary" disabled={busy || !name.trim()}>{busy ? 'Creating…' : 'Create project'}</button>
                </form>
              ) : <span className="small muted">Only owners and admins can create projects.</span>
            ) : null}
            {err ? <div className="notice err" role="alert">{err}</div> : null}
            {!project && projects.length ? (
              <div className="row tight small"><span className="muted">Or set up an existing project:</span>{projects.map((p) => <Link key={p.id} href={`/onboarding?project=${p.id}`}>{p.name}</Link>)}</div>
            ) : null}
          </section>

          <section className="card" style={{ gap: 14, opacity: project ? 1 : 0.5 }} aria-disabled={!project}>
            <h2 className="h2">Install {PLATFORMS.find((p) => p.id === pf)?.name}</h2>
            <div className="col g8">
              <div className="row between center"><span className="text2" style={{ fontSize: 13 }}>1. Add the package</span><Copy text={install} /></div>
              <pre className="code">{install}</pre>
            </div>
            <div className="col g8">
              <div className="row between center"><span className="text2" style={{ fontSize: 13 }}>2. Start it when your app loads</span><Copy text={init} /></div>
              <pre className="code" style={{ color: 'var(--text-2)' }}>{init}</pre>
            </div>
            <div className="row tight small">
              <span className="chip">Compiled native core</span><span className="chip">Aadhaar, PAN, phone redacted on device</span><span className="chip">Works offline, sends on reconnect</span>
            </div>
          </section>
        </div>

        <aside className="col f1" style={{ gap: 14 }}>
          <section className="card ai">
            {!project ? <span className="text2" style={{ fontSize: 14 }}>Create the project first. You get a public ingest key right away.</span>
              : test.state === 'done' ? (
                <div className="col g10">
                  <span style={{ fontSize: 16, fontWeight: 600 }} className="green">First event received</span>
                  <span className="text2" style={{ fontSize: 13 }}>NazarTestError · {test.msg}. Source maps: not uploaded yet.</span>
                  <Link className="btn primary" href={`/issues/${test.issueId}`}>Open the issue</Link>
                </div>
              ) : (
                <div className="col g12">
                  <div className="row center"><span className="pulse" /><span style={{ fontSize: 16, fontWeight: 600 }}>{test.state === 'waiting' ? 'Event sent, waiting for the issue…' : 'Waiting for your first event…'}</span></div>
                  <span className="text2" style={{ fontSize: 13, lineHeight: 1.5 }}>Run your app, or send a test event through the real ingest endpoint to check the setup without touching code.</span>
                  <button className="btn primary" disabled={test.state === 'sending' || test.state === 'waiting' || !publicKey} onClick={sendTest}>{test.state === 'sending' ? 'Sending…' : 'Send test event'}</button>
                  {test.state === 'failed' ? <div className="notice err wrap-any" role="alert">{test.msg}</div> : null}
                </div>
              )}
          </section>
          {project ? (
            <section className="card tight" style={{ fontSize: 13, gap: 10 }}>
              <div className="kv"><span className="muted">Project</span><span>{project.name}</span></div>
              <div className="kv"><span className="muted">Project id</span><span className="mono">{project.id}</span></div>
              <div className="kv"><span className="muted">Data region</span><span>India · fixed</span></div>
              <div className="kv" style={{ alignItems: 'center' }}><span className="muted">Ingest key</span><span className="mono wrap-any">{publicKey ?? 'no active key'}</span></div>
              <div className="kv"><span className="muted">Endpoint</span><span className="mono wrap-any">{ingestUrl}{local ? ' (local)' : ''}</span></div>
              <span className="muted2 small">The ingest key is public and safe to ship in your app. It can only send events to this project. Limit it to your origins or app ids in Settings.</span>
            </section>
          ) : null}
          <section className="card tight" style={{ fontSize: 13, gap: 8 }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Readable stack traces</span>
            <span className="text2">Upload source maps for each release or OTA bundle with an API token that has <span className="mono">debug-files:write</span>:</span>
            <code className="inset small wrap-any" style={{ padding: '8px 10px' }}>{`curl -X POST "${local ? ingestUrl : '<dashboard>'}/api/debug-files?projectId=${project?.id ?? 'p_…'}&release=1.4.2&name=index.android.bundle.map" -H "authorization: Bearer nz_tok_…" --data-binary @index.android.bundle.map`}</code>
          </section>
        </aside>
      </div>
    </main>
  );
}
