'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Eye } from '@/components/icons.tsx';
import { splitCitations, type Cite } from '@/components/CitedText.tsx';
import { api, ApiError } from '@/lib/client/api.ts';
import { fmtInr } from '@/lib/format.ts';

interface Step { tool: string; server: string; input: unknown; output: string; ms: number; error?: string }
export interface TraceView { id: string | null; question: string; answer: string; citations: Cite[]; steps: Step[]; model: string; inputTokens: number; outputTokens: number; costInr: number }
interface Turn { q: string; a: TraceView | null; error?: string; pending?: boolean }

function Answer({ t, active, onCite }: { t: TraceView; active: number | null; onCite: (n: number) => void }) {
  const paras = t.answer.split(/\n{2,}/);
  return (
    <>
      {paras.map((para, i) => (
        <p key={i}>{splitCitations(para).map((s, k) => s.kind === 'text' ? <span key={k}>{s.value}</span>
          : <button type="button" key={k} className="cite" onClick={() => onCite(s.n)} aria-label={`Source ${s.n}`}>{s.n}</button>)}</p>
      ))}
      {t.citations.length ? (
        <div className="col g8" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          <span className="small muted">Sources</span>
          {t.citations.map((c) => (
            <div key={c.n} id={`source-${c.n}`} className={`source${active === c.n ? ' on' : ''}`}>
              <span className="n">{c.n}</span><span className="grow wrap-any">{c.label}</span><span className="small muted2">{c.source}</span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

export function AskChat({ initialQuestion, initialTrace, aiEnabled, recent, tools }: {
  initialQuestion: string; initialTrace: TraceView | null; aiEnabled: boolean; recent: { id: string; question: string; kind: string }[]; tools: string[];
}) {
  const [turns, setTurns] = useState<Turn[]>(initialTrace ? [{ q: initialTrace.question, a: initialTrace }] : []);
  const [q, setQ] = useState(initialQuestion);
  const [showTrace, setShowTrace] = useState(true);
  const [active, setActive] = useState<number | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [turns.length]);
  const busy = turns.some((t) => t.pending);
  const last = [...turns].reverse().find((t) => t.a)?.a ?? null;

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    const question = q.trim();
    if (!question || busy) return;
    const history = turns.filter((t) => t.a).flatMap((t) => [{ role: 'user' as const, content: t.q }, { role: 'assistant' as const, content: t.a!.answer }]).slice(-20);
    setTurns((ts) => [...ts, { q: question, a: null, pending: true }]);
    setQ('');
    try {
      const r = await api<TraceView & { traceId: string | null }>('/api/ask', { method: 'POST', body: { question, history } });
      setTurns((ts) => ts.map((t, i) => i === ts.length - 1 ? { q: question, a: { ...r, id: r.traceId, question } } : t));
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Something went wrong.';
      setTurns((ts) => ts.map((t, i) => i === ts.length - 1 ? { q: question, a: null, error: msg } : t));
    }
  }

  return (
    <main className="main flush">
      <section className="col g16" style={{ flex: '999 1 520px', minWidth: 0, padding: '24px clamp(16px, 3vw, 36px) 28px', gap: 18 }}>
        <div className="row between center">
          <div className="col"><h1 className="h1 sm">Ask Nazar</h1><span className="small text2">Answers from your Nazar data and connected tools · every claim cited</span></div>
          <button type="button" className="btn" onClick={() => setShowTrace(!showTrace)}>{showTrace ? 'Hide trace' : 'Show trace'}</button>
        </div>
        {!aiEnabled ? <div className="notice warn">AI is off for this org. You can read past traces, but new questions are blocked.</div> : null}
        {turns.length === 0 ? (
          <div className="card tight">
            <span className="text2" style={{ fontSize: 14 }}>Ask about errors, releases, users or your connected tools. For example:</span>
            {['Why did crashes go up after the last release?', 'Which issues hit the most users this week?', 'Is the checkout crash still happening on Android?'].map((s) => (
              <button key={s} type="button" className="btn sm" style={{ justifyContent: 'flex-start' }} onClick={() => setQ(s)}>{s}</button>
            ))}
            {recent.length ? <><span className="small muted" style={{ marginTop: 8 }}>Recent</span>{recent.map((r) => <Link key={r.id} href={`/ask?trace=${r.id}`} className="small wrap-any">{r.kind === 'triage' ? 'Triage: ' : ''}{r.question}</Link>)}</> : null}
          </div>
        ) : null}
        {turns.map((t, i) => (
          <div key={i} className="col g12">
            <div className="bubble-q">{t.q}</div>
            <article className="answer">
              <div className="answer-logo"><Eye /></div>
              <div className="answer-body">
                {t.pending ? <p className="muted">Looking through your data…</p> : t.error ? <div className="notice err" role="alert">{t.error}</div>
                  : t.a ? <Answer t={t.a} active={active} onCite={setActive} /> : null}
              </div>
            </article>
          </div>
        ))}
        <div ref={endRef} />
        <form className="composer" onSubmit={send}>
          <label className="sr-only" htmlFor="ask">Ask a question</label>
          <textarea id="ask" rows={2} maxLength={2000} value={q} disabled={!aiEnabled} placeholder="Ask about your errors, releases, users or connected tools…"
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
          <div className="row between center tight">
            <div className="row tight">{tools.map((t) => <span key={t} className="chip">{t}</span>)}</div>
            <button className="btn primary" disabled={!aiEnabled || busy || !q.trim()} style={{ minHeight: 40 }}>{busy ? 'Thinking…' : 'Ask'}</button>
          </div>
        </form>
      </section>

      {showTrace ? (
        <aside aria-label="Answer trace" className="trace">
          <div className="col"><h2 className="h2">Trace</h2><span className="small muted">How the last answer was built, step by step</span></div>
          {!last ? <span className="small muted">Ask a question to see which tools were called and what each returned.</span> : (
            <>
              {last.steps.map((s, i) => (
                <div className="step" key={i}>
                  <div className="rail"><span className={`dot${s.error ? ' err' : s.server === 'model' || s.tool === 'compose' ? ' model' : s.server && s.server !== 'nazar' ? ' ext' : ''}`} /><span className="line" /></div>
                  <div className="body">
                    <div className="row between tight"><span className="mono small" style={{ color: 'var(--text)' }}>{s.tool}</span><span className="small muted2">{s.ms < 1000 ? `${s.ms} ms` : `${(s.ms / 1000).toFixed(1)} s`}</span></div>
                    <span className="small muted">{s.server}</span>
                    <span className="text2 wrap-any" style={{ fontSize: 13 }}>{s.error ? `Error: ${s.error}` : s.output.slice(0, 400)}</span>
                  </div>
                </div>
              ))}
              <div className="inset grid-2" style={{ fontSize: 12 }}>
                <div><div className="muted">Model</div>{last.model}</div>
                <div><div className="muted">Data region</div>India</div>
                <div><div className="muted">Tokens</div>{(last.inputTokens / 1000).toFixed(1)}k in · {(last.outputTokens / 1000).toFixed(1)}k out</div>
                <div><div className="muted">Cost</div>{fmtInr(last.costInr)}</div>
                <div><div className="muted">Tool calls</div>{last.steps.length}</div>
                <div><div className="muted">Actions taken</div>none without you</div>
              </div>
              {last.id ? <span className="small muted mono">trace {last.id}</span> : null}
            </>
          )}
        </aside>
      ) : null}
    </main>
  );
}
