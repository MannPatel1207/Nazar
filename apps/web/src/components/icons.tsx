// Inline SVG icons (paths from docs/design/Sidebar.dc.html). No icon fonts, no emoji.
export const ICON = {
  overview: 'M3 12l9-8 9 8M5 10v10h14V10',
  issues: 'M12 3l9 16H3zM12 10v4M12 17h.01',
  releases: 'M4 17l5-5 4 4 7-8M14 8h6v6',
  ask: 'M12 3l2.2 5.3L20 9l-4.4 3.8L17 19l-5-3.1L7 19l1.4-6.2L4 9l5.8-.7z',
  perf: 'M12 13l4-4M4 18a8 8 0 1116 0',
  replays: 'M5 4l14 8-14 8z',
  uptime: 'M3 12h4l3-7 4 14 3-7h4',
  logs: 'M4 6h16M4 12h16M4 18h10',
  connections: 'M9 7V3M15 7V3M7 7h10v4a5 5 0 01-10 0zM12 16v5',
  add: 'M12 5v14M5 12h14',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12l2-1-2-4-2 .5-1.5-1.5L16 4h-4l-.5 2L10 7.5 8 7 6 11l2 1-2 1 2 4 2-.5 1.5 1.5.5 2h4l.5-2 1.5-1.5 2 .5 2-4z',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-3.5-3.5',
  chevrons: 'M7 10l5-5 5 5M7 14l5 5 5-5',
  down: 'M6 9l6 6 6-6',
  out: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  check: 'M5 12l5 5 9-10'
} as const;

export function Icon({ d, size = 18, stroke = 'currentColor', width = 1.8, title }: { d: string; size?: number; stroke?: string; width?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}>
      {title ? <title>{title}</title> : null}
      <path d={d} />
    </svg>
  );
}

export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 30 30" aria-hidden="true">
      <rect width="30" height="30" rx="8" fill="#19d38a" />
      <path d="M5 15c3-5 6.5-7 10-7s7 2 10 7c-3 5-6.5 7-10 7s-7-2-10-7z" fill="none" stroke="#04140d" strokeWidth="2" />
      <circle cx="15" cy="15" r="3.4" fill="#04140d" />
    </svg>
  );
}

export function Eye({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 30 30" aria-hidden="true">
      <path d="M5 15c3-5 6.5-7 10-7s7 2 10 7c-3 5-6.5 7-10 7s-7-2-10-7z" fill="none" stroke="#04140d" strokeWidth="2.4" />
      <circle cx="15" cy="15" r="3.4" fill="#04140d" />
    </svg>
  );
}

export function LevelBadge({ level, large }: { level: string; large?: boolean }) {
  const label = level === 'fatal' ? 'FATAL' : level === 'error' ? 'ERROR' : level === 'warning' ? 'WARN' : 'INFO';
  return <span className={`lvl ${level}${large ? ' lg' : ''}`}>{label}</span>;
}
