// In-isolate limits. A Cloudflare Worker runs many isolates, so these are per isolate, not global:
// a client spread over N isolates gets up to N x the limit. Good enough to stop a runaway agent
// loop; a global limit needs Upstash Redis (ADR 0002) and is listed as later work.

export class TokenBucket {
  private buckets = new Map<string, { tokens: number; at: number }>();
  readonly capacity: number;
  readonly perSecond: number;
  private now: () => number;
  private maxKeys: number;

  constructor(opts: { capacity?: number; perMinute?: number; now?: () => number; maxKeys?: number } = {}) {
    this.capacity = opts.capacity ?? 60;
    this.perSecond = (opts.perMinute ?? 60) / 60;
    this.now = opts.now ?? Date.now;
    this.maxKeys = opts.maxKeys ?? 10_000;
  }

  // Takes one token. Returns 0 when allowed, otherwise the seconds to wait.
  take(key: string): number {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxKeys) this.buckets.delete(this.buckets.keys().next().value as string);
      b = { tokens: this.capacity, at: t };
    } else {
      b.tokens = Math.min(this.capacity, b.tokens + ((t - b.at) / 1000) * this.perSecond);
      b.at = t;
    }
    this.buckets.delete(key);
    this.buckets.set(key, b); // keep insertion order = recency, so eviction drops the idlest key
    if (b.tokens >= 1) { b.tokens -= 1; return 0; }
    return Math.max(1, Math.ceil((1 - b.tokens) / this.perSecond));
  }
}

// Remembers when each token was last written as "used", so last_used_at is updated at most once
// a minute per token per isolate instead of on every request.
export class TouchThrottle {
  private last = new Map<string, number>();
  private intervalMs: number;
  private now: () => number;
  constructor(opts: { intervalMs?: number; now?: () => number } = {}) {
    this.intervalMs = opts.intervalMs ?? 60_000;
    this.now = opts.now ?? Date.now;
  }
  due(tokenId: string): boolean {
    const t = this.now();
    const prev = this.last.get(tokenId);
    if (prev !== undefined && t - prev < this.intervalMs) return false;
    if (this.last.size >= 10_000) this.last.clear();
    this.last.set(tokenId, t);
    return true;
  }
}
