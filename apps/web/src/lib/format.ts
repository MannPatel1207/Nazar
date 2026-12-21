// Formatting shared by server and client components. Indian digit grouping (12,34,567).

const nf = new Intl.NumberFormat('en-IN');
export const fmtNum = (n: number) => nf.format(Math.round(n));

export function fmtCompact(n: number): string {
  if (n >= 1e7) return (n / 1e7).toFixed(1).replace(/\.0$/, '') + ' Cr';
  if (n >= 1e5) return (n / 1e5).toFixed(1).replace(/\.0$/, '') + ' L';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
}

export function fmtInr(n: number, digits = 2): string {
  return '₹' + new Intl.NumberFormat('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 60) return `${d} d ago`;
  return new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function age(iso: string | null | undefined, now = Date.now()): string {
  const a = timeAgo(iso, now);
  return a.endsWith(' ago') ? a.slice(0, -4) : a;
}

export function fmtDateTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
}

export function fmtClock(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso.slice(11, 23);
  const d = new Date(t + 330 * 60_000); // IST
  return d.toISOString().slice(11, 23);
}

export const pct = (x: number, digits = 2) => `${(x * 100).toFixed(digits)}%`;

export function initials(name: string): string {
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return ((parts[0][0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : parts[0][1] ?? '')).toUpperCase();
}

export const LEVEL_LABEL: Record<string, string> = { fatal: 'FATAL', error: 'ERROR', warning: 'WARN', info: 'INFO' };
