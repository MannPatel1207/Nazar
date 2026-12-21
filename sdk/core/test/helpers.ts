// Test support: a fake clock, an in-memory "network" that runs the real ingest handler, and a
// recording fetch. No real waits anywhere.

import { handle } from '../../../services/ingest-worker/src/handler.ts';
import type { Deps, EventRow, KeyRecord } from '../../../services/ingest-worker/src/handler.ts';
import type { Clock, FetchLike, HttpRequestInit, QueueStorage } from '../src/index.ts';

export const T0 = Date.parse('2026-12-20T10:00:00Z');

export class FakeClock implements Clock {
  t = T0;
  private seq = 0;
  timers = new Map<number, { at: number; fn: () => void }>();
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + Math.max(0, ms), fn });
    return id;
  };
  clearTimeout = (h: unknown) => { this.timers.delete(h as number); };
  /** Earliest pending timer, ms from now. */
  nextIn(): number | null {
    let min: number | null = null;
    for (const { at } of this.timers.values()) if (min === null || at < min) min = at;
    return min === null ? null : min - this.t;
  }
  /** Moves time forward, running due timers in order and letting promises settle between them. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const e of this.timers) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
      await settle();
    }
    this.t = end;
    await settle();
  }
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
}

export const KEY: KeyRecord = { orgId: 'o_test', projectId: 'p_test', active: true, allowedOrigins: [], allowedBundleIds: [], retentionDays: 30 };

export interface SentRequest { url: string; init: HttpRequestInit; json: any; status: number }

export type NetMode = 'online' | 'offline' | { status: number; headers?: Record<string, string> };

/** fetch that hands requests to the real ingest handle() with fake stores. */
export function ingestNetwork(opts: { key?: KeyRecord } = {}) {
  const rows: EventRow[] = [];
  const sent: SentRequest[] = [];
  const net = { mode: 'online' as NetMode };
  const deps: Deps = {
    now: () => new Date(T0),
    keys: { get: async (k) => (k === 'nz_pub_test' ? opts.key ?? KEY : null) },
    events: { append: async (r) => { rows.push(...r); } },
    issues: { status: async () => null },
    jobs: { enqueue: async () => {} }
  };
  const fetch: FetchLike = async (url, init) => {
    const json = await decodeBody(init);
    if (net.mode === 'offline') { sent.push({ url, init, json, status: 0 }); throw new TypeError('Failed to fetch'); }
    if (typeof net.mode === 'object') {
      sent.push({ url, init, json, status: net.mode.status });
      return new Response(JSON.stringify({ error: 'x' }), { status: net.mode.status, headers: net.mode.headers ?? {} });
    }
    const res = await handle(new Request(url, { method: init.method, headers: init.headers, body: init.body as BodyInit }), deps);
    sent.push({ url, init, json, status: res.status });
    return res;
  };
  return { fetch, rows, sent, net, deps };
}

export async function decodeBody(init: HttpRequestInit): Promise<any> {
  if (typeof init.body === 'string') return JSON.parse(init.body);
  let bytes: Uint8Array = init.body;
  if (init.headers['content-encoding'] === 'gzip') {
    const s = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(s).arrayBuffer());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function mapStorage(): QueueStorage & { map: Map<string, string>; writes: number } {
  const map = new Map<string, string>();
  const s = {
    map,
    writes: 0,
    get: (k: string) => map.get(k) ?? null,
    set: (k: string, v: string) => { s.writes++; map.set(k, v); }
  };
  return s;
}

export function baseOptions(extra: Record<string, unknown> = {}) {
  return { key: 'nz_pub_test', projectId: 'p_test', endpoint: 'https://in.ingest.example', release: { version: '1.4.2' }, environment: 'test', ...extra };
}
