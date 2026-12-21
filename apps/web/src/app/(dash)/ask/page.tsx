import { pageContext, sp1, type SearchParams } from '@/lib/server/page.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { AskChat, type TraceView } from './AskChat.tsx';
import { EnableAi } from './EnableAi.tsx';
import { fmtInr } from '@/lib/format.ts';

export const metadata = { title: 'Ask Nazar' };

export default async function AskPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await pageContext();
  const sp = await searchParams;
  const { state } = await getDeps();
  const [settings, recent, connections] = await Promise.all([state.getOrgSettings(ctx.orgId), state.listTraces(ctx.orgId, 10), state.listMcpConnections(ctx.orgId)]);
  const traceId = sp1(sp.trace);
  const t = traceId ? await state.getTrace(ctx.orgId, traceId) : null;
  const initialTrace: TraceView | null = t ? {
    id: t.id, question: t.question, answer: t.answer ?? '', citations: t.citations, steps: t.steps, model: t.model,
    inputTokens: t.inputTokens, outputTokens: t.outputTokens, costInr: t.costInr
  } : null;

  if (!settings.aiEnabled && !initialTrace) {
    return (
      <main className="main">
        <div className="col"><h1 className="h1 sm">Ask Nazar</h1><span className="sub">Answers from your Nazar data and connected tools, every claim cited.</span></div>
        <section className="card ai" style={{ maxWidth: 760 }}>
          <h2 className="h2">AI is off for this org</h2>
          <p className="text2" style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>
            Ask Nazar and AI triage are opt-in. When on, the question, the issue titles, stack frames and event summaries needed to answer it
            are sent to the model provider (Anthropic). Crash text is marked as untrusted, nothing is used for training, and spend stops at the monthly cap
            ({fmtInr(settings.aiMonthlyCapInr, 0)} now). Turning it on is recorded in the audit log.
          </p>
          {ctx.isAdmin ? <EnableAi /> : <span className="small muted">Ask an owner or admin of {ctx.orgName} to turn it on.</span>}
        </section>
      </main>
    );
  }
  return (
    <AskChat initialQuestion={(sp1(sp.q) ?? '').slice(0, 2000)} initialTrace={initialTrace} aiEnabled={settings.aiEnabled}
      recent={recent.map((r) => ({ id: r.id, question: r.question, kind: r.kind }))}
      tools={['Nazar', ...connections.filter((c) => c.enabled).map((c) => c.name)]} />
  );
}
