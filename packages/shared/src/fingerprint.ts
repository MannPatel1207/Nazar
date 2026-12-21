// Stage-1 grouping, cheap enough for the ingest Worker. Minified positions are stable inside
// one release, so frames are keyed per release. After symbolication (issue jobs), issues with
// the same readable stack are merged across releases (stage 2, not here).

import type { Item } from './envelope.ts';

export type FingerprintMethod = 'override' | 'frames' | 'stack' | 'message';

const TOP_FRAMES = 5;

export function normalizeMessage(s: string): string {
  return s
    .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, '<uuid>')
    .replace(/\b0x[0-9a-fA-F]+\b|\b[0-9a-fA-F]{12,}\b/g, '<hex>')
    .replace(/(["'`])[^"'`\n]{0,200}\1/g, '<str>')
    .replace(/\d+(\.\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 512);
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fingerprintParts(item: Item): { method: FingerprintMethod; parts: string[] } {
  if (item.fingerprint && item.fingerprint.length > 0) return { method: 'override', parts: ['o', ...item.fingerprint] };
  const release = item.release?.bundle ?? item.release?.version ?? '-';
  const ex = item.exception;
  if (ex?.frames && ex.frames.length > 0) {
    const inApp = ex.frames.filter((f) => f.inApp);
    const chosen = (inApp.length > 0 ? inApp : ex.frames).slice(0, TOP_FRAMES);
    return { method: 'frames', parts: ['f', release, ex.type, ...chosen.map((f) => `${f.fn ?? '?'}|${f.file ?? '?'}|${f.line ?? ''}:${f.col ?? ''}`)] };
  }
  if (ex?.stack) {
    const lines = ex.stack.split('\n').map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith(ex.type)).slice(0, TOP_FRAMES);
    if (lines.length > 0) return { method: 'stack', parts: ['s', release, ex.type, ...lines] };
  }
  const text = ex ? `${ex.type}: ${ex.value ?? ''}` : (item.message ?? '');
  return { method: 'message', parts: ['m', normalizeMessage(text)] };
}

export async function fingerprint(projectId: string, item: Item): Promise<{ hash: string; method: FingerprintMethod }> {
  const { method, parts } = fingerprintParts(item);
  const hash = (await sha256Hex(projectId + '\u0000' + parts.join('\u0000'))).slice(0, 32);
  return { hash, method };
}
