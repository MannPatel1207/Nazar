// Turns minified JS / Hermes stack frames into original source locations using source maps
// uploaded per release (debug_files + BlobStore). Runs at view time on the dashboard (Node),
// never on the ingest path. Interim JavaScript implementation (source-map-js); ADR 0003's Rust
// symbolicator (dSYM, ProGuard, NDK) replaces it later behind the same function.

import { SourceMapConsumer } from 'source-map-js';
import type { BlobStore, StateStore } from '../../stores/src/index.ts';

export interface RawFrame { fn?: string; file?: string; line?: number; col?: number; inApp?: boolean }
export interface SymFrame extends RawFrame {
  symbolicated: boolean;
  original?: { file: string; line: number; col: number; fn?: string };
  context?: { pre: string[]; line: string; post: string[] } | null;
}
export interface SymbolicateResult { frames: SymFrame[]; symbolicated: boolean; missing: string[] }
export interface SymbolicateDeps { state: StateStore; blobs: BlobStore }

export const MAX_MAP_BYTES = 20 * 1024 * 1024;
const CONTEXT = 3;

// Debug files are stored under this key. name = basename of the minified file + ".map".
export const debugFileKey = (orgId: string, projectId: string, releaseKey: string, name: string) =>
  `debug/${orgId}/${projectId}/${encodeURIComponent(releaseKey)}/${encodeURIComponent(name)}`;

// "app:///index.android.bundle?platform=android#x" -> "index.android.bundle.map"
export function mapNameFor(file: string): string {
  const clean = file.split(/[?#]/)[0];
  const base = clean.slice(clean.lastIndexOf('/') + 1) || clean;
  return base + '.map';
}

// Small per-process cache: parsing a large map is the expensive part.
const cache = new Map<string, SourceMapConsumer>();
const CACHE_MAX = 4;
function remember(key: string, c: SourceMapConsumer) {
  cache.delete(key);
  cache.set(key, c);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}

async function consumerFor(deps: SymbolicateDeps, blobKey: string): Promise<SourceMapConsumer | null> {
  const hit = cache.get(blobKey);
  if (hit) { remember(blobKey, hit); return hit; }
  const bytes = await deps.blobs.get(blobKey);
  if (!bytes || bytes.byteLength > MAX_MAP_BYTES) return null;
  try {
    const raw = JSON.parse(new TextDecoder().decode(bytes));
    if (!raw || typeof raw !== 'object' || raw.version !== 3 || 'sections' in raw) return null; // indexed maps not supported yet
    const c = new SourceMapConsumer(raw);
    remember(blobKey, c);
    return c;
  } catch {
    return null;
  }
}

const isInApp = (source: string) => !/(^|\/)node_modules\//.test(source) && !/^webpack\/(bootstrap|runtime)/.test(source);
const cleanSource = (s: string) => s.replace(/^webpack:\/\/\/?/, '').replace(/^\.\//, '');

export async function symbolicateFrames(
  deps: SymbolicateDeps, orgId: string, projectId: string, releaseKey: string, frames: RawFrame[]
): Promise<SymbolicateResult> {
  const files = releaseKey ? await deps.state.findDebugFiles(orgId, projectId, releaseKey) : [];
  const missing = new Set<string>();
  let any = false;
  const out: SymFrame[] = [];
  for (const f of frames.slice(0, 200)) {
    if (!f.file || !f.line || f.col === undefined) { out.push({ ...f, symbolicated: false }); continue; }
    const want = mapNameFor(f.file);
    const df = files.find((x) => x.name === want) ?? (files.length === 1 ? files[0] : undefined);
    if (!df) { missing.add(want); out.push({ ...f, symbolicated: false }); continue; }
    const c = await consumerFor(deps, df.blobKey);
    if (!c) { missing.add(want); out.push({ ...f, symbolicated: false }); continue; }
    // Stack columns are 1-based; source maps are 0-based.
    const pos = c.originalPositionFor({ line: f.line, column: Math.max(f.col - 1, 0) });
    if (!pos.source || pos.line == null) { out.push({ ...f, symbolicated: false }); continue; }
    any = true;
    const source = cleanSource(pos.source);
    let context: SymFrame['context'] = null;
    const content = c.sourceContentFor(pos.source, true);
    if (content) {
      const lines = content.split('\n');
      const i = pos.line - 1;
      if (i >= 0 && i < lines.length) {
        const cut = (s: string) => s.slice(0, 300);
        context = { pre: lines.slice(Math.max(0, i - CONTEXT), i).map(cut), line: cut(lines[i]), post: lines.slice(i + 1, i + 1 + CONTEXT).map(cut) };
      }
    }
    out.push({
      ...f, symbolicated: true, inApp: isInApp(source),
      original: { file: source, line: pos.line, col: (pos.column ?? 0) + 1, fn: pos.name ?? f.fn },
      context
    });
  }
  return { frames: out, symbolicated: any, missing: [...missing] };
}

// Readable culprit for an issue once symbolicated: "onPlaceOrder in src/screens/Checkout.tsx".
export function culpritFrom(frames: SymFrame[]): string | null {
  const f = frames.find((x) => x.symbolicated && x.inApp) ?? frames.find((x) => x.symbolicated);
  return f?.original ? `${f.original.fn ?? '?'} in ${f.original.file}` : null;
}
