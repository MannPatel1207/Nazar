'use client';
import { useState } from 'react';
import type { SymFrame } from '../../../../../../../packages/symbolicate/src/index.ts';

// Frames come from crash reports: rendered as text only.
function loc(f: SymFrame): string {
  const o = f.original;
  if (o) return `${o.file}:${o.line}:${o.col}`;
  return [f.file ?? '?', f.line ?? '', f.col ?? ''].filter((x) => x !== '').join(':');
}
const fnOf = (f: SymFrame) => f.original?.fn ?? f.fn ?? '<anonymous>';

function rawText(frames: SymFrame[], raw: string, type: string, value: string): string {
  if (raw) return raw;
  return [`${type}${value ? ': ' + value : ''}`, ...frames.map((f) => `    at ${f.fn ?? '<anonymous>'} (${[f.file ?? '?', f.line ?? '', f.col ?? ''].filter((x) => x !== '').join(':')})`)].join('\n');
}

export function StackTrace({ frames, raw, exceptionType, exceptionValue, symbolicated, missing, releaseKey }: {
  frames: SymFrame[]; raw: string; exceptionType: string; exceptionValue: string; symbolicated: boolean; missing: string[]; releaseKey: string;
}) {
  const hasInApp = frames.some((f) => f.inApp);
  const [mode, setMode] = useState<'app' | 'full' | 'raw'>(hasInApp ? 'app' : 'full');
  const [showLib, setShowLib] = useState(false);

  // "Your code": in-app frames, with each run of library frames collapsed into one line.
  const groups: ({ kind: 'frame'; f: SymFrame; idx: number } | { kind: 'lib'; n: number; key: string })[] = [];
  frames.forEach((f, idx) => {
    if (mode === 'full' || f.inApp || showLib) groups.push({ kind: 'frame', f, idx });
    else {
      const last = groups[groups.length - 1];
      if (last && last.kind === 'lib') last.n++;
      else groups.push({ kind: 'lib', n: 1, key: `lib-${idx}` });
    }
  });

  return (
    <section className="card flush">
      <div className="card-head" style={{ padding: '14px 18px', borderBottom: '1px solid var(--line)' }}>
        <h2 className="h2 sm">Stack trace</h2>
        <div className="seg" role="group" aria-label="Stack trace view">
          {hasInApp ? <button type="button" className={mode === 'app' ? 'on' : ''} onClick={() => setMode('app')}>Your code</button> : null}
          <button type="button" className={mode === 'full' ? 'on' : ''} onClick={() => setMode('full')}>Full</button>
          <button type="button" className={mode === 'raw' ? 'on' : ''} onClick={() => setMode('raw')}>Raw</button>
        </div>
      </div>
      {exceptionType ? (
        <div style={{ padding: '10px 18px', borderBottom: '1px solid var(--line-2)', fontSize: 13 }} className="wrap-any">
          <b className="mono">{exceptionType}</b>{exceptionValue ? <span className="text2">: {exceptionValue}</span> : null}
        </div>
      ) : null}
      {mode === 'raw' || frames.length === 0 ? (
        <pre className="raw">{rawText(frames, raw, exceptionType, exceptionValue) || 'No stack trace in the latest event.'}</pre>
      ) : (
        <div>
          {groups.map((g) => g.kind === 'lib' ? (
            <button type="button" key={g.key} className="lib-frames" onClick={() => setShowLib(true)}>▸ {g.n} library {g.n === 1 ? 'frame' : 'frames'}</button>
          ) : (
            <div key={g.idx}>
              <div className={`frame${g.idx === 0 ? ' top' : ''}`}>
                <span className="wrap-any"><b>{fnOf(g.f)}</b> <span className="loc">{loc(g.f)}</span></span>
                {g.f.inApp ? <span className="inapp">in app</span> : null}
              </div>
              {g.f.context ? (
                <pre className="context">
                  {g.f.context.pre.map((l, k) => <span key={`p${k}`}>{l}{'\n'}</span>)}
                  <span className="hl">{g.f.context.line}</span>{'\n'}
                  {g.f.context.post.map((l, k) => <span key={`q${k}`}>{l}{'\n'}</span>)}
                </pre>
              ) : null}
            </div>
          ))}
        </div>
      )}
      <div style={{ padding: '10px 18px', borderTop: '1px solid var(--line)', fontSize: 12 }} className="muted">
        {symbolicated
          ? `Symbolicated with the source map uploaded for ${releaseKey}.`
          : releaseKey
            ? `Not symbolicated: no source map for release ${releaseKey}${missing.length ? ` (missing ${missing.join(', ')})` : ''}. Upload one with the CLI or the OTA hook.`
            : 'Not symbolicated: the event has no release.'}
      </div>
    </section>
  );
}
