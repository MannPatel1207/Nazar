// Truncation to the protocol v1 schema limits (protocol/v1/envelope.schema.json), so ingest never
// drops an item of ours for being too large.

import type { Frame, Item } from './types.ts';

export const LIMITS = {
  items: 100,
  gzipBytes: 64 * 1024,
  rawBytes: 256 * 1024,
  frames: 200,
  breadcrumbs: 100,
  tags: 50
};

const cut = (s: unknown, max: number): string | undefined => {
  if (s === undefined || s === null) return undefined;
  const str = typeof s === 'string' ? s : String(s);
  return str.length > max ? str.slice(0, max) : str;
};

function nonEmpty(s: string | undefined, fallback: string): string {
  return s && s.length > 0 ? s : fallback;
}

function fitFrame(f: Frame): Frame {
  const o: Frame = {};
  if (f.fn !== undefined) o.fn = cut(f.fn, 512);
  if (f.file !== undefined) o.file = cut(f.file, 1024);
  if (typeof f.line === 'number' && Number.isInteger(f.line) && f.line >= 0) o.line = f.line;
  if (typeof f.col === 'number' && Number.isInteger(f.col) && f.col >= 0) o.col = f.col;
  if (typeof f.inApp === 'boolean') o.inApp = f.inApp;
  return o;
}

/** Returns a copy of the item with every field inside the schema limits. */
export function fitItem(item: Item): Item {
  const o: Item = { type: item.type, id: item.id, ts: item.ts, level: item.level };
  if (typeof item.handled === 'boolean') o.handled = item.handled;
  if (item.exception) {
    const ex = item.exception;
    o.exception = { type: nonEmpty(cut(ex.type, 256), 'Error') };
    if (ex.value !== undefined) o.exception.value = cut(ex.value, 8192);
    if (ex.stack !== undefined) o.exception.stack = cut(ex.stack, 65536);
    if (Array.isArray(ex.frames)) o.exception.frames = ex.frames.slice(0, LIMITS.frames).map(fitFrame);
  }
  if (item.message !== undefined) o.message = cut(item.message, 8192);
  if (item.platform !== undefined) o.platform = item.platform;
  if (item.environment !== undefined) o.environment = cut(item.environment, 64);
  if (item.release && item.release.version) {
    const r = item.release;
    o.release = { version: nonEmpty(cut(r.version, 64), 'unknown') };
    if (r.build !== undefined) o.release.build = cut(r.build, 64);
    if (r.bundle !== undefined) o.release.bundle = cut(r.bundle, 128);
    if (r.channel !== undefined) o.release.channel = cut(r.channel, 64);
  }
  if (item.device) {
    const d = item.device;
    const dev: NonNullable<Item['device']> = {};
    if (d.os !== undefined) dev.os = cut(d.os, 32);
    if (d.osv !== undefined) dev.osv = cut(d.osv, 32);
    if (d.model !== undefined) dev.model = cut(d.model, 64);
    if (d.net !== undefined) dev.net = cut(d.net, 16);
    if (typeof d.lowData === 'boolean') dev.lowData = d.lowData;
    o.device = dev;
  }
  if (item.user && item.user.id !== undefined) o.user = { id: cut(item.user.id, 128) };
  if (item.screen !== undefined) o.screen = cut(item.screen, 256);
  if (item.tags) {
    const tags: Record<string, string> = {};
    let n = 0;
    for (const [k, v] of Object.entries(item.tags)) {
      if (n >= LIMITS.tags) break;
      const key = cut(k, 32) as string;
      if (key in tags) continue;
      tags[key] = cut(v, 200) as string;
      n++;
    }
    o.tags = tags;
  }
  if (item.breadcrumbs) {
    o.breadcrumbs = item.breadcrumbs.slice(-LIMITS.breadcrumbs).map((b) => ({ t: b.t, k: b.k, m: cut(b.m, 1024) as string }));
  }
  if (item.fingerprint && item.fingerprint.length > 0) o.fingerprint = item.fingerprint.slice(0, 8).map((s) => cut(s, 256) as string);
  if (item.count !== undefined) o.count = Math.max(1, Math.min(10000, Math.floor(item.count)));
  return o;
}

/**
 * Makes an item smaller when a single item does not fit a request on its own.
 * step 1: drop the raw stack when frames exist, keep 20 breadcrumbs
 * step 2: 50 frames, no breadcrumbs, 8 KB stack
 * step 3: no frames, no stack, 1 KB value/message
 */
export function shrinkItem(item: Item, step: number): Item {
  const o: Item = { ...item };
  if (o.exception) o.exception = { ...o.exception };
  const ex = o.exception;
  if (step >= 1) {
    if (ex && ex.frames && ex.frames.length > 0) delete ex.stack;
    if (o.breadcrumbs) o.breadcrumbs = o.breadcrumbs.slice(-20);
  }
  if (step >= 2) {
    if (ex?.frames) ex.frames = ex.frames.slice(0, 50);
    if (ex?.stack) ex.stack = ex.stack.slice(0, 8192);
    delete o.breadcrumbs;
  }
  if (step >= 3) {
    if (ex) { delete ex.frames; delete ex.stack; if (ex.value) ex.value = ex.value.slice(0, 1024); }
    if (o.message) o.message = o.message.slice(0, 1024);
    delete o.tags;
  }
  return o;
}
