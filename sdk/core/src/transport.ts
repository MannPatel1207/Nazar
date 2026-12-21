// Delivery: batches of at most 100 items and 64 KB gzip (256 KB when the runtime has no
// CompressionStream), one request in flight at a time, exponential backoff with jitter,
// Retry-After honoured, permanent rejections dropped. Never throws.

import type { Clock, FetchLike, FlushOptions, Item } from './types.ts';
import type { PersistentQueue } from './queue.ts';
import { LIMITS, shrinkItem } from './limits.ts';
import { gzip, iso, utf8 } from './util.ts';

export const FLUSH_INTERVAL_MS = 5_000;
export const BACKOFF_MIN_MS = 5_000;
export const BACKOFF_MAX_MS = 15 * 60_000;
export const RETRY_AFTER_MAX_MS = 60 * 60_000;
const KEEPALIVE_MAX = 64 * 1024;

export interface TransportConfig {
  url: string;
  key: string;
  appBundleId?: string;
  sdk: { name: string; version: string };
  fetch: FetchLike | undefined;
  clock: Clock;
  random: () => number;
  queue: PersistentQueue;
  log: (...a: unknown[]) => void;
}

type Outcome = 'sent' | 'dropped' | 'retry' | 'blocked';

interface Encoded { body: string | Uint8Array; gzip: boolean; bytes: number }

export function parseRetryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  const at = Date.parse(v);
  if (!Number.isNaN(at)) return Math.max(0, at - now);
  return null;
}

export class Transport {
  private cfg: TransportConfig;
  private timer: unknown = null;
  private timerAt = 0;
  private chain: Promise<boolean> = Promise.resolve(true);
  private closed = false;
  /** Consecutive failed attempts. */
  failures = 0;
  /** No scheduled attempt before this time (backoff). */
  nextAttemptAt = 0;
  /** Server asked us to wait (429/503 Retry-After); even explicit flushes wait. */
  retryAfterUntil = 0;
  /** Requests made, for diagnostics and tests. */
  requests = 0;

  constructor(cfg: TransportConfig) { this.cfg = cfg; }

  /** Ensure a send is scheduled while items are queued. */
  schedule(): void {
    try {
      if (this.closed || this.cfg.queue.pending() === 0) return;
      const now = this.cfg.clock.now();
      const block = Math.max(this.nextAttemptAt, this.retryAfterUntil);
      if (this.timer !== null) {
        // A pending timer is fine unless backoff / Retry-After now ends later: then push it out.
        if (this.timerAt >= block) return;
        this.setTimer(Math.max(0, block - now));
        return;
      }
      this.setTimer(Math.max(now + FLUSH_INTERVAL_MS, block) - now);
    } catch (e) { this.cfg.log('schedule failed', e); }
  }

  private setTimer(ms: number): void {
    if (this.timer !== null) this.cfg.clock.clearTimeout(this.timer);
    this.timerAt = this.cfg.clock.now() + ms;
    this.timer = this.cfg.clock.setTimeout(() => {
      this.timer = null;
      void this.run({ scheduled: true });
    }, Math.max(0, ms));
  }

  /** Sends everything queued now. Resolves true when the queue is empty. */
  flush(opts: FlushOptions = {}): Promise<boolean> {
    const p = this.run({ scheduled: false, keepalive: opts.keepalive });
    if (!opts.timeoutMs) return p;
    return new Promise<boolean>((resolve) => {
      let done = false;
      const h = this.cfg.clock.setTimeout(() => { if (!done) { done = true; resolve(false); } }, opts.timeoutMs as number);
      p.then((r) => { if (!done) { done = true; this.cfg.clock.clearTimeout(h); resolve(r); } });
    });
  }

  /** Resolves when the current send (if any) has finished. */
  whenIdle(): Promise<boolean> { return this.chain; }

  close(): void {
    this.closed = true;
    this.cancelTimer();
  }

  private cancelTimer(): void {
    if (this.timer !== null) { this.cfg.clock.clearTimeout(this.timer); this.timer = null; }
  }

  private run(o: { scheduled: boolean; keepalive?: boolean }): Promise<boolean> {
    this.chain = this.chain.then(() => this.drain(o), () => this.drain(o)).catch((e) => {
      this.cfg.log('transport error', e);
      return false;
    });
    return this.chain;
  }

  private async drain(o: { scheduled: boolean; keepalive?: boolean }): Promise<boolean> {
    const q = this.cfg.queue;
    for (;;) {
      if (q.pending() === 0) {
        if (q.size() === 0) this.cancelTimer();
        return q.size() === 0;
      }
      const now = this.cfg.clock.now();
      if (now < this.retryAfterUntil || (o.scheduled && now < this.nextAttemptAt)) { this.schedule(); return false; }
      if (!this.cfg.fetch) { this.cfg.log('no fetch available; events stay queued'); return false; }
      const outcome = await this.sendOne(o.keepalive === true);
      if (outcome === 'retry' || outcome === 'blocked') { this.schedule(); return false; }
    }
  }

  private envelope(items: Item[]): string {
    return JSON.stringify({ v: 1, sdk: this.cfg.sdk, sentAt: iso(this.cfg.clock.now()), items });
  }

  private async encode(items: Item[]): Promise<Encoded> {
    const json = this.envelope(items);
    const raw = utf8(json);
    const z = await gzip(raw);
    if (z && z.byteLength < raw.byteLength) return { body: z, gzip: true, bytes: z.byteLength };
    return { body: json, gzip: false, bytes: raw.byteLength };
  }

  private fits(e: Encoded): boolean {
    return e.gzip ? e.bytes <= LIMITS.gzipBytes : e.bytes <= LIMITS.rawBytes;
  }

  /** Takes one batch, sizes it to the limits, sends it and applies the response. */
  private async sendOne(keepalive: boolean): Promise<Outcome> {
    const q = this.cfg.queue;
    const batch = q.take(LIMITS.items);
    let items = batch.map((e) => e.i);
    let encoded: Encoded | null = null;

    // Halve the batch until it fits; a single item that still does not fit is shrunk, then dropped.
    for (;;) {
      encoded = await this.encode(items);
      if (this.fits(encoded)) break;
      if (items.length > 1) { items = items.slice(0, Math.ceil(items.length / 2)); continue; }
      let ok = false;
      for (let step = 1; step <= 3 && !ok; step++) {
        const small = shrinkItem(items[0], step);
        encoded = await this.encode([small]);
        if (this.fits(encoded)) { ok = true; items = [small]; q.replace(small); }
      }
      if (!ok) {
        this.cfg.log('item too large even after shrinking; dropped', items[0].id);
        q.release(batch.map((e) => e.i.id).filter((id) => id !== items[0].id));
        q.remove([items[0].id]);
        return 'dropped';
      }
      break;
    }
    const ids = items.map((i) => i.id);
    q.release(batch.map((e) => e.i.id).filter((id) => !ids.includes(id)));

    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-key': this.cfg.key };
    if (this.cfg.appBundleId) headers['x-app-bundle'] = this.cfg.appBundleId;
    if (encoded.gzip) headers['content-encoding'] = 'gzip';

    let status = 0;
    let retryAfter: string | null = null;
    try {
      this.requests++;
      const res = await (this.cfg.fetch as FetchLike)(this.cfg.url, {
        method: 'POST', headers, body: encoded.body,
        keepalive: keepalive && encoded.bytes <= KEEPALIVE_MAX ? true : undefined
      });
      status = res.status;
      try { retryAfter = res.headers.get('retry-after'); } catch { retryAfter = null; }
    } catch (e) {
      this.cfg.log('network error; will retry', e);
      q.release(ids);
      this.backoff();
      return 'retry';
    }

    const now = this.cfg.clock.now();
    if (status >= 200 && status < 300) {
      q.remove(ids);
      this.failures = 0;
      this.nextAttemptAt = 0;
      return 'sent';
    }
    if (status === 429 || status === 503) {
      q.release(ids);
      this.failures++;
      const wait = parseRetryAfter(retryAfter, now) ?? this.backoffDelay();
      this.retryAfterUntil = now + Math.min(RETRY_AFTER_MAX_MS, Math.max(0, wait));
      this.nextAttemptAt = this.retryAfterUntil;
      return 'blocked';
    }
    if (status >= 400 && status < 500 && status !== 408) {
      // 400/401/403/413/415 and other client errors: the batch would never succeed.
      this.cfg.log(`ingest rejected batch with ${status}; ${ids.length} item(s) dropped`);
      q.remove(ids);
      return 'dropped';
    }
    // 5xx, 408, odd statuses: transient.
    q.release(ids);
    this.backoff();
    return 'retry';
  }

  private backoffDelay(): number {
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * Math.pow(2, Math.max(0, this.failures - 1)));
    const jitter = 1 + 0.25 * Math.min(1, Math.max(0, this.cfg.random()));
    return Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_MIN_MS, Math.round(base * jitter)));
  }

  private backoff(): void {
    this.failures++;
    this.nextAttemptAt = this.cfg.clock.now() + this.backoffDelay();
  }
}
