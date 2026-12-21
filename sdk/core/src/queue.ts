// Persistent event queue over a synchronous QueueStorage. Every mutation is a synchronous
// read-modify-write, so an item is on disk before capture returns (a fatal crash right after
// capture still leaves the event for the next launch). If storage fails (quota, private mode),
// the queue keeps working in memory.

import type { Item, QueueStorage } from './types.ts';

export interface Entry {
  i: Item;     // the scrubbed, size-limited item
  f?: 1;       // fatal
  k?: string;  // dedupe key
  a: number;   // first seen (ms), for the 10 s dedupe window
}

export const MAX_QUEUE = 100;
export const DEDUPE_MS = 10_000;

export function memoryStorage(): QueueStorage {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); } };
}

export class PersistentQueue {
  private storage: QueueStorage;
  private key: string;
  private max: number;
  private mem: Entry[] | null = null; // set when storage is unusable
  private inflight = new Set<string>();
  onError: (e: unknown) => void = () => {};

  constructor(storage: QueueStorage, key: string, max = MAX_QUEUE) {
    this.storage = storage;
    this.key = key;
    this.max = max;
  }

  private read(): Entry[] {
    if (this.mem) return this.mem;
    try {
      const raw = this.storage.get(this.key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((e) => e && typeof e === 'object' && e.i && typeof e.i === 'object' && typeof e.i.id === 'string');
    } catch (e) {
      this.onError(e);
      return [];
    }
  }

  private write(entries: Entry[]): void {
    if (this.mem) { this.mem = entries; return; }
    let list = entries;
    for (let attempt = 0; attempt < 4; attempt++) {
      try { this.storage.set(this.key, JSON.stringify(list)); return; }
      catch (e) {
        this.onError(e);
        // Probably quota: shed the older half of non-fatal items and try again.
        const nonFatal = list.filter((x) => !x.f && !this.inflight.has(x.i.id));
        if (nonFatal.length === 0) break;
        const drop = new Set(nonFatal.slice(0, Math.ceil(nonFatal.length / 2)).map((x) => x.i.id));
        list = list.filter((x) => !drop.has(x.i.id));
      }
    }
    this.mem = entries; // storage unusable (not just full): carry on in memory with everything
  }

  size(): number { return this.read().length; }
  pending(): number { return this.read().filter((e) => !this.inflight.has(e.i.id)).length; }
  entries(): Entry[] { return this.read(); }

  /** Adds an item, or bumps `count` of an identical queued item seen in the last 10 s. */
  push(item: Item, fatal: boolean, dedupeKey: string | undefined, now: number): 'added' | 'deduped' {
    const list = this.read();
    if (dedupeKey) {
      for (let j = list.length - 1; j >= 0; j--) {
        const e = list[j];
        if (e.k === dedupeKey && now - e.a < DEDUPE_MS && !this.inflight.has(e.i.id)) {
          e.i = { ...e.i, count: Math.min(10000, (e.i.count ?? 1) + 1) };
          if (fatal) { e.f = 1; e.i = { ...e.i, level: 'fatal' }; }
          this.write(list);
          return 'deduped';
        }
      }
    }
    const entry: Entry = { i: item, a: now };
    if (fatal) entry.f = 1;
    if (dedupeKey) entry.k = dedupeKey;
    list.push(entry);
    while (list.length > this.max) {
      // Oldest non-fatal, not in flight, goes first; then the oldest of anything not in flight.
      let idx = list.findIndex((e) => !e.f && !this.inflight.has(e.i.id));
      if (idx < 0) idx = list.findIndex((e) => !this.inflight.has(e.i.id));
      if (idx < 0) idx = 0;
      list.splice(idx, 1);
    }
    this.write(list);
    return 'added';
  }

  /** Marks up to n queued items as in flight and returns them, oldest first. */
  take(n: number): Entry[] {
    const out = this.read().filter((e) => !this.inflight.has(e.i.id)).slice(0, n);
    for (const e of out) this.inflight.add(e.i.id);
    return out;
  }

  /** Removes items (delivered or permanently rejected). */
  remove(ids: string[]): void {
    const drop = new Set(ids);
    for (const id of ids) this.inflight.delete(id);
    const list = this.read();
    const next = list.filter((e) => !drop.has(e.i.id));
    if (next.length !== list.length) this.write(next);
  }

  /** Returns items to the queue after a failed attempt. */
  release(ids: string[]): void { for (const id of ids) this.inflight.delete(id); }

  /** Replaces a queued item (used when an item had to be shrunk to fit a request). */
  replace(item: Item): void {
    const list = this.read();
    const e = list.find((x) => x.i.id === item.id);
    if (e) { e.i = item; this.write(list); }
  }
}
