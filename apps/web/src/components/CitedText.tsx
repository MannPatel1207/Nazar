import Link from 'next/link';

export interface Cite { n: number; label: string; source: string; ref: string }

// Plain text with [n] markers -> text nodes and numbered citation chips. No markdown, no HTML:
// AI answers can quote crash text, which is untrusted.
export function splitCitations(text: string): ({ kind: 'text'; value: string } | { kind: 'cite'; n: number })[] {
  const out: ({ kind: 'text'; value: string } | { kind: 'cite'; n: number })[] = [];
  const re = /\[(\d{1,3})\]/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ kind: 'text', value: text.slice(last, m.index) });
    out.push({ kind: 'cite', n: Number(m[1]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', value: text.slice(last) });
  return out;
}

export function CitedText({ text, citations, traceId }: { text: string; citations: Cite[]; traceId?: string | null }) {
  const byN = new Map(citations.map((c) => [c.n, c]));
  return (
    <>
      {splitCitations(text).map((p, i) => {
        if (p.kind === 'text') return <span key={i}>{p.value}</span>;
        const c = byN.get(p.n);
        const title = c ? `${c.label} · ${c.source}` : `Source ${p.n}`;
        return traceId
          ? <Link key={i} className="cite" href={`/ask?trace=${encodeURIComponent(traceId)}#source-${p.n}`} title={title}>{p.n}</Link>
          : <span key={i} className="cite" title={title}>{p.n}</span>;
      })}
    </>
  );
}
