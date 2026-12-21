// Small platform-agnostic helpers: ids, timestamps, UTF-8 encoding, gzip, safe logging.

const g = globalThis as Record<string, any>;

export function uuid4(random: () => number = Math.random): string {
  try {
    const c = g.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    if (c && typeof c.getRandomValues === 'function') {
      const b = new Uint8Array(16);
      c.getRandomValues(b);
      return fromBytes(b);
    }
  } catch { /* fall through */ }
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = Math.floor(random() * 256) & 255;
  return fromBytes(b);
}

function fromBytes(b: Uint8Array): string {
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  let h = '';
  for (let i = 0; i < 16; i++) {
    h += (b[i] + 0x100).toString(16).slice(1);
    if (i === 3 || i === 5 || i === 7 || i === 9) h += '-';
  }
  return h;
}

export const iso = (ms: number): string => new Date(ms).toISOString();

export function utf8(s: string): Uint8Array {
  if (typeof g.TextEncoder === 'function') return new g.TextEncoder().encode(s);
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

/** gzip with CompressionStream when the runtime has it; null otherwise. */
export async function gzip(data: Uint8Array): Promise<Uint8Array | null> {
  const CS = g.CompressionStream;
  if (typeof CS !== 'function') return null;
  try {
    const cs = new CS('gzip');
    const w = cs.writable.getWriter();
    w.write(data).catch(() => {});
    w.close().catch(() => {});
    const r = cs.readable.getReader();
    const chunks: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      chunks.push(value);
      n += value.byteLength;
    }
    const out = new Uint8Array(n);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.byteLength; }
    return out;
  } catch {
    return null;
  }
}

export function defaultClock() {
  return {
    now: () => Date.now(),
    setTimeout: (fn: () => void, ms: number): unknown => {
      const h = g.setTimeout(fn, ms);
      // Never keep a Node process alive just for a pending flush.
      if (h && typeof h.unref === 'function') h.unref();
      return h;
    },
    clearTimeout: (h: unknown) => g.clearTimeout(h)
  };
}

// The original console methods, captured before any integration wraps them.
const origConsole: Record<string, (...a: unknown[]) => void> = {};
try { for (const k of ['warn', 'error']) origConsole[k] = g.console?.[k]?.bind(g.console); } catch { /* ignore */ }

export function debugLog(enabled: boolean, ...args: unknown[]): void {
  if (!enabled) return;
  try { origConsole.warn?.('[nazar]', ...args); } catch { /* ignore */ }
}

/** Strip query string and fragment; keep only the path for same-origin URLs. */
export function describeUrl(url: string, baseOrigin?: string): string {
  let u = String(url);
  const cut = u.search(/[?#]/);
  if (cut >= 0) u = u.slice(0, cut);
  if (baseOrigin && u.startsWith(baseOrigin + '/')) u = u.slice(baseOrigin.length);
  return u;
}

export function safeString(x: unknown): string {
  if (typeof x === 'string') return x;
  try {
    if (x instanceof Error) return `${x.name}: ${x.message}`;
    if (typeof x === 'object' && x !== null) return JSON.stringify(x) ?? String(x);
    return String(x);
  } catch {
    return Object.prototype.toString.call(x);
  }
}
