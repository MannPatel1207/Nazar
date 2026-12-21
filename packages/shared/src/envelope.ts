// Validation for the v1 envelope (protocol/v1/envelope.schema.json), hand-written so the
// ingest Worker stays dependency-free and inside the free-tier CPU budget.
// A broken envelope rejects the request; a broken item is dropped on its own.

export type Level = 'fatal' | 'error' | 'warning' | 'info';
export type Platform = 'android' | 'ios' | 'react-native' | 'web' | 'node' | 'flutter' | 'other';

export interface Frame { fn?: string; file?: string; line?: number; col?: number; inApp?: boolean }
export interface Breadcrumb { t: string; k: 'nav' | 'http' | 'tap' | 'app' | 'console' | 'log' | 'ota'; m: string }

export interface Item {
  type: 'error' | 'message';
  id: string;
  ts: string;
  level: Level;
  handled?: boolean;
  exception?: { type: string; value?: string; stack?: string; frames?: Frame[] };
  message?: string;
  platform?: Platform;
  environment?: string;
  release?: { version: string; build?: string; bundle?: string; channel?: string };
  device?: { os?: string; osv?: string; model?: string; net?: string; lowData?: boolean };
  user?: { id?: string };
  screen?: string;
  tags?: Record<string, string>;
  breadcrumbs?: Breadcrumb[];
  fingerprint?: string[];
  count?: number;
}

export interface Envelope { v: 1; sdk: { name: string; version: string }; sentAt: string; items: unknown[] }
export interface Dropped { i: number; reason: string }

export type EnvelopeResult =
  | { ok: true; envelope: Envelope; items: { i: number; item: Item }[]; dropped: Dropped[] }
  | { ok: false; error: string };

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const LEVELS = new Set(['fatal', 'error', 'warning', 'info']);
const PLATFORMS = new Set(['android', 'ios', 'react-native', 'web', 'node', 'flutter', 'other']);
const CRUMB_KINDS = new Set(['nav', 'http', 'tap', 'app', 'console', 'log', 'ota']);
const ITEM_KEYS = new Set(['type', 'id', 'ts', 'level', 'handled', 'exception', 'message', 'platform', 'environment', 'release', 'device', 'user', 'screen', 'tags', 'breadcrumbs', 'fingerprint', 'count']);

export const MAX_ITEMS = 100;

class Bad extends Error {}
const fail = (reason: string): never => { throw new Bad(reason); };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isTs = (x: unknown): x is string => typeof x === 'string' && x.length <= 40 && ISO.test(x) && !Number.isNaN(Date.parse(x));

function str(o: Record<string, unknown>, key: string, max: number, path: string, required = false, min = 0): void {
  const v = o[key];
  if (v === undefined) { if (required) fail('missing:' + path); return; }
  if (typeof v !== 'string' || v.length < min) fail('invalid:' + path);
  if ((v as string).length > max) fail('too_large:' + path);
}

function onlyKeys(o: Record<string, unknown>, allowed: string[], path: string): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) fail('unknown:' + (path ? path + '.' : '') + k);
}

function int(o: Record<string, unknown>, key: string, min: number, max: number, path: string): void {
  const v = o[key];
  if (v === undefined) return;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) fail('invalid:' + path);
}

function bool(o: Record<string, unknown>, key: string, path: string): void {
  if (o[key] !== undefined && typeof o[key] !== 'boolean') fail('invalid:' + path);
}

function obj(o: Record<string, unknown>, key: string, path: string): Record<string, unknown> | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (!isObj(v)) fail('invalid:' + path);
  return v as Record<string, unknown>;
}

export function validateItem(raw: unknown): Item {
  if (!isObj(raw)) fail('invalid:item');
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!ITEM_KEYS.has(k)) fail('unknown:' + k);

  if (o.type !== 'error' && o.type !== 'message') fail(o.type === undefined ? 'missing:type' : 'invalid:type');
  if (o.id === undefined) fail('missing:id');
  if (typeof o.id !== 'string' || !UUID.test(o.id)) fail('invalid:id');
  if (o.ts === undefined) fail('missing:ts');
  if (!isTs(o.ts)) fail('invalid:ts');
  if (o.level === undefined) fail('missing:level');
  if (typeof o.level !== 'string' || !LEVELS.has(o.level)) fail('invalid:level');

  if (o.type === 'error' && o.exception === undefined) fail('missing:exception');
  if (o.type === 'message' && o.message === undefined) fail('missing:message');

  const ex = obj(o, 'exception', 'exception');
  if (ex) {
    onlyKeys(ex, ['type', 'value', 'stack', 'frames'], 'exception');
    str(ex, 'type', 256, 'exception.type', true, 1);
    str(ex, 'value', 8192, 'exception.value');
    str(ex, 'stack', 65536, 'exception.stack');
    if (ex.frames !== undefined) {
      if (!Array.isArray(ex.frames)) fail('invalid:exception.frames');
      const frames = ex.frames as unknown[];
      if (frames.length > 200) fail('too_large:exception.frames');
      for (const f of frames) {
        if (!isObj(f)) fail('invalid:exception.frames');
        const fr = f as Record<string, unknown>;
        onlyKeys(fr, ['fn', 'file', 'line', 'col', 'inApp'], 'exception.frames');
        str(fr, 'fn', 512, 'exception.frames.fn');
        str(fr, 'file', 1024, 'exception.frames.file');
        int(fr, 'line', 0, Number.MAX_SAFE_INTEGER, 'exception.frames.line');
        int(fr, 'col', 0, Number.MAX_SAFE_INTEGER, 'exception.frames.col');
        bool(fr, 'inApp', 'exception.frames.inApp');
      }
    }
  }
  str(o, 'message', 8192, 'message');
  bool(o, 'handled', 'handled');
  if (o.platform !== undefined && (typeof o.platform !== 'string' || !PLATFORMS.has(o.platform))) fail('invalid:platform');
  str(o, 'environment', 64, 'environment');

  const rel = obj(o, 'release', 'release');
  if (rel) {
    onlyKeys(rel, ['version', 'build', 'bundle', 'channel'], 'release');
    str(rel, 'version', 64, 'release.version', true, 1);
    str(rel, 'build', 64, 'release.build');
    str(rel, 'bundle', 128, 'release.bundle');
    str(rel, 'channel', 64, 'release.channel');
  }
  const dev = obj(o, 'device', 'device');
  if (dev) {
    onlyKeys(dev, ['os', 'osv', 'model', 'net', 'lowData'], 'device');
    str(dev, 'os', 32, 'device.os'); str(dev, 'osv', 32, 'device.osv'); str(dev, 'model', 64, 'device.model'); str(dev, 'net', 16, 'device.net');
    bool(dev, 'lowData', 'device.lowData');
  }
  const user = obj(o, 'user', 'user');
  if (user) { onlyKeys(user, ['id'], 'user'); str(user, 'id', 128, 'user.id'); }
  str(o, 'screen', 256, 'screen');

  const tags = obj(o, 'tags', 'tags');
  if (tags) {
    const keys = Object.keys(tags);
    if (keys.length > 50) fail('too_large:tags');
    for (const k of keys) {
      if (k.length > 32) fail('too_large:tags');
      if (typeof tags[k] !== 'string') fail('invalid:tags');
      if ((tags[k] as string).length > 200) fail('too_large:tags');
    }
  }
  if (o.breadcrumbs !== undefined) {
    if (!Array.isArray(o.breadcrumbs)) fail('invalid:breadcrumbs');
    const crumbs = o.breadcrumbs as unknown[];
    if (crumbs.length > 100) fail('too_large:breadcrumbs');
    for (const c of crumbs) {
      if (!isObj(c)) fail('invalid:breadcrumbs');
      const b = c as Record<string, unknown>;
      onlyKeys(b, ['t', 'k', 'm'], 'breadcrumbs');
      if (!isTs(b.t)) fail('invalid:breadcrumbs.t');
      if (typeof b.k !== 'string' || !CRUMB_KINDS.has(b.k)) fail('invalid:breadcrumbs.k');
      str(b, 'm', 1024, 'breadcrumbs.m', true);
    }
  }
  if (o.fingerprint !== undefined) {
    const fp = o.fingerprint;
    if (!Array.isArray(fp) || fp.length < 1 || fp.length > 8 || fp.some((x) => typeof x !== 'string' || x.length > 256)) fail('invalid:fingerprint');
  }
  int(o, 'count', 1, 10000, 'count');
  return o as unknown as Item;
}

export function validateEnvelope(body: unknown): EnvelopeResult {
  try {
    if (!isObj(body)) fail('invalid:body');
    const b = body as Record<string, unknown>;
    if (b.v === undefined) fail('missing:v');
    if (b.v !== 1) fail('invalid:v');
    if (b.sdk === undefined) fail('missing:sdk');
    if (!isObj(b.sdk)) fail('invalid:sdk');
    const sdk = b.sdk as Record<string, unknown>;
    onlyKeys(sdk, ['name', 'version'], 'sdk');
    str(sdk, 'name', 64, 'sdk.name', true, 1);
    str(sdk, 'version', 32, 'sdk.version', true, 1);
    if (b.sentAt === undefined) fail('missing:sentAt');
    if (!isTs(b.sentAt)) fail('invalid:sentAt');
    if (b.items === undefined) fail('missing:items');
    if (!Array.isArray(b.items) || b.items.length < 1) fail('invalid:items');
    if ((b.items as unknown[]).length > MAX_ITEMS) fail('too_large:items');
    onlyKeys(b, ['v', 'sdk', 'sentAt', 'items'], '');
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message };
    throw e;
  }
  const env = body as unknown as Envelope;
  const items: { i: number; item: Item }[] = [];
  const dropped: Dropped[] = [];
  env.items.forEach((raw, i) => {
    try { items.push({ i, item: validateItem(raw) }); }
    catch (e) { if (e instanceof Bad) dropped.push({ i, reason: e.message }); else throw e; }
  });
  return { ok: true, envelope: env, items, dropped };
}
