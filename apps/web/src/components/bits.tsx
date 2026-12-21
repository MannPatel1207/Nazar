// Small server-safe building blocks shared by pages. Everything that comes from events is rendered
// as React text children (escaped); none of it goes into href, style or HTML.
import Link from 'next/link';
import { LevelBadge } from './icons.tsx';
import { fmtCompact, fmtNum, initials } from '@/lib/format.ts';
import type { IssueRow } from '@/lib/server/data.ts';

export function Sparkline({ values, level }: { values: number[] | null; level: string }) {
  if (!values || values.length === 0) return <span className="muted small">—</span>;
  const max = Math.max(1, ...values);
  const step = 100 / Math.max(1, values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(24 - (v / max) * 21).toFixed(1)}`).join(' ');
  const color = level === 'fatal' ? '#ff6b81' : level === 'error' ? '#f2b84b' : '#6cb6ff';
  return (
    <svg width="100" height="26" viewBox="0 0 100 26" role="img" aria-label={`Events in the last 24 hours, peak ${max} per hour`}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" />
    </svg>
  );
}

export function IssueCell({ row, link = true }: { row: IssueRow; link?: boolean }) {
  const i = row.issue;
  const inner = (
    <>
      <span className="issue-line">
        <LevelBadge level={i.level} />
        <span className="ttl">{i.title}</span>
        {row.isNew && i.status === 'unresolved' ? <span className="tag new">New</span> : null}
        {row.regressed ? <span className="tag regressed">Regressed</span> : null}
        {i.status === 'resolved' ? <span className="tag resolved">Resolved{i.resolvedInRelease ? ` in ${i.resolvedInRelease}` : ''}</span> : null}
        {i.status === 'ignored' ? <span className="tag ignored">Ignored</span> : null}
      </span>
      <span className="issue-sub">{[i.culprit, row.projectName, i.shortId, i.lastRelease ? `v${i.lastRelease}` : ''].filter(Boolean).join(' · ')}</span>
    </>
  );
  return link ? <Link href={`/issues/${i.id}`} className="issue-cell">{inner}</Link> : <div className="issue-cell">{inner}</div>;
}

export function Avatar({ name }: { name: string | null }) {
  if (!name) return <span className="avatar empty" title="Unassigned">+</span>;
  return <span className="avatar" title={name}>{initials(name)}</span>;
}

export function Stat({ label, value, delta, tone, red }: { label: string; value: string; delta?: string; tone?: 'good' | 'bad' | 'neutral'; red?: boolean }) {
  return (
    <div className={`stat${red ? ' red' : ''}`}>
      <span className="label">{label}</span>
      <span className="num">{value}</span>
      {delta ? <span className="delta" style={{ color: red ? undefined : tone === 'good' ? 'var(--accent)' : tone === 'bad' ? 'var(--red-2)' : 'var(--muted)' }}>{delta}</span> : null}
    </div>
  );
}

export function Bar({ ratio, color }: { ratio: number; color?: string }) {
  const w = Math.max(0, Math.min(100, ratio * 100));
  return <div className="track"><div className="fill" style={{ width: `${w}%`, background: color }} /></div>;
}

export { fmtCompact, fmtNum };
