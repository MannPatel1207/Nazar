// NazarClient: turns errors and messages into protocol v1 items, scrubs them on the device,
// queues them persistently and hands them to the transport. No public method ever throws.

import { scrubItem } from '../../../packages/shared/src/scrub.ts';
import { validateItem } from '../../../packages/shared/src/envelope.ts';
import type {
  Breadcrumb, BreadcrumbInput, CaptureContext, Clock, FlushOptions, Item, Level, NazarOptions, Release
} from './types.ts';
import { Scope } from './scope.ts';
import { PersistentQueue, memoryStorage } from './queue.ts';
import { Transport } from './transport.ts';
import { parseStack } from './stack.ts';
import { fitItem } from './limits.ts';
import { debugLog, defaultClock, iso, safeString, uuid4 } from './util.ts';

export const SDK_VERSION = '0.1.0';
export const DEFAULT_ENDPOINT = 'https://in.ingest.nazar.dev';
const CRUMB_KINDS = new Set(['nav', 'http', 'tap', 'app', 'console', 'log', 'ota']);
const LEVELS = new Set(['fatal', 'error', 'warning', 'info']);

export interface ErrorParts { type: string; value?: string; stack?: string }

export function describeError(err: unknown): ErrorParts {
  try {
    if (err && typeof err === 'object') {
      const e = err as { name?: unknown; message?: unknown; stack?: unknown; constructor?: { name?: unknown } };
      if ('message' in e || 'stack' in e) {
        const ctor = e.constructor && typeof e.constructor.name === 'string' && e.constructor.name !== 'Object' ? e.constructor.name : '';
        const type = (typeof e.name === 'string' && e.name) || ctor || 'Error';
        const out: ErrorParts = { type };
        if (e.message !== undefined) out.value = safeString(e.message);
        if (typeof e.stack === 'string') out.stack = e.stack;
        return out;
      }
    }
    return { type: 'NonError', value: safeString(err) };
  } catch {
    return { type: 'NonError', value: '[unserializable]' };
  }
}

export class NazarClient {
  private opts: NazarOptions | null = null;
  private clock: Clock = defaultClock();
  private random: () => number = Math.random;
  private queue: PersistentQueue | null = null;
  private _transport: Transport | null = null;
  private scopes: Scope[] = [new Scope()];
  private crumbs: Breadcrumb[] = [];
  private maxCrumbs = 30;
  private teardowns: (() => void)[] = [];
  private active = false;

  /** Configures the client. Returns false (and stays inert) when disabled or misconfigured. */
  init(options: NazarOptions): boolean {
    try {
      if (this.opts) this.shutdown();
      if (!options || options.enabled === false) return false;
      const debug = options.debug === true;
      if (!options.key || !options.projectId) {
        debugLog(debug, 'init: `key` and `projectId` are required; SDK disabled');
        return false;
      }
      this.opts = { ...options };
      this.clock = options.clock ?? defaultClock();
      this.random = options.random ?? Math.random;
      this.maxCrumbs = Math.max(0, Math.min(100, Math.floor(options.maxBreadcrumbs ?? 30)));
      const endpoint = (options.endpoint ?? DEFAULT_ENDPOINT).replace(/\/+$/, '');
      this.queue = new PersistentQueue(options.storage ?? memoryStorage(), `nazar.q.${options.projectId}`);
      this.queue.onError = (e) => debugLog(debug, 'queue storage error', e);
      const g = globalThis as Record<string, any>;
      const fetchFn = options.fetch ?? (typeof g.fetch === 'function' ? g.fetch.bind(g) : undefined);
      this._transport = new Transport({
        url: `${endpoint}/api/${encodeURIComponent(options.projectId)}/events`,
        key: options.key,
        appBundleId: options.appBundleId,
        sdk: options.sdk ?? { name: 'nazar.core', version: SDK_VERSION },
        fetch: fetchFn,
        clock: this.clock,
        random: this.random,
        queue: this.queue,
        log: (...a) => debugLog(debug, ...a)
      });
      this.active = true;
      // Deliver what the previous session left behind (e.g. a fatal crash).
      this._transport.schedule();
      return true;
    } catch (e) {
      this.active = false;
      debugLog(options?.debug === true, 'init failed', e);
      return false;
    }
  }

  get enabled(): boolean { return this.active; }
  get options(): Readonly<NazarOptions> | null { return this.opts; }
  /** Internal: the transport, for platform layers and tests. */
  get transport(): Transport | null { return this._transport; }
  /** Internal: endpoint base URL, so integrations can skip the SDK's own requests. */
  get endpoint(): string { return (this.opts?.endpoint ?? DEFAULT_ENDPOINT).replace(/\/+$/, ''); }

  /** Current time from the client's clock (ms). */
  now(): number { return this.clock.now(); }

  private get scope(): Scope { return this.scopes[this.scopes.length - 1]; }

  captureException(err: unknown, ctx: CaptureContext = {}): string | undefined {
    try {
      if (!this.active) return undefined;
      const parts = describeError(err);
      const exception: NonNullable<Item['exception']> = { type: parts.type };
      if (parts.value !== undefined) exception.value = parts.value;
      if (parts.stack !== undefined) {
        exception.stack = parts.stack;
        const frames = parseStack(parts.stack);
        if (frames.length > 0) exception.frames = frames;
      }
      const item = this.base('error', ctx.level ?? 'error', ctx);
      item.exception = exception;
      return this.process(item);
    } catch (e) {
      this.log('captureException failed', e);
      return undefined;
    }
  }

  captureMessage(message: string, level: Level = 'info', ctx: CaptureContext = {}): string | undefined {
    try {
      if (!this.active) return undefined;
      const item = this.base('message', ctx.level ?? level, ctx);
      item.message = safeString(message);
      return this.process(item);
    } catch (e) {
      this.log('captureMessage failed', e);
      return undefined;
    }
  }

  addBreadcrumb(crumb: BreadcrumbInput): void {
    try {
      if (!this.active || this.maxCrumbs === 0 || !crumb) return;
      const k = crumb.k && CRUMB_KINDS.has(crumb.k) ? crumb.k : 'log';
      const t = typeof crumb.t === 'string' && !Number.isNaN(Date.parse(crumb.t)) ? crumb.t : iso(this.clock.now());
      const m = safeString(crumb.m ?? '');
      this.crumbs.push({ t, k, m: m.length > 1024 ? m.slice(0, 1024) : m });
      if (this.crumbs.length > this.maxCrumbs) this.crumbs.splice(0, this.crumbs.length - this.maxCrumbs);
    } catch { /* never throw */ }
  }

  setUser(user: { id: string | number } | null): void { this.scope.setUser(user); }
  setTag(key: string, value: string): void { this.scope.setTag(key, value); }
  setScreen(name: string | null | undefined): void { this.scope.setScreen(name); }
  getScreen(): string | undefined { return this.scope.screen; }

  /** Runs `fn` with a temporary copy of the current scope. Changes are discarded afterwards. */
  withScope<T>(fn: (scope: Scope) => T): T | undefined {
    const s = this.scope.clone();
    this.scopes.push(s);
    // Errors thrown by the app's own callback propagate unchanged; the scope is popped regardless.
    try { return fn(s); }
    finally { const i = this.scopes.lastIndexOf(s); if (i > 0) this.scopes.splice(i, 1); }
  }

  /** Sends everything queued. Resolves true when the queue is empty. */
  flush(opts: FlushOptions | number = {}): Promise<boolean> {
    try {
      if (!this._transport) return Promise.resolve(true);
      return this._transport.flush(typeof opts === 'number' ? { timeoutMs: opts } : opts);
    } catch {
      return Promise.resolve(false);
    }
  }

  /** Flushes (bounded by timeoutMs, default 2 s), removes integrations and stops the client. */
  async close(timeoutMs = 2000): Promise<boolean> {
    let ok = false;
    try { ok = await this.flush({ timeoutMs }); } catch { ok = false; }
    this.shutdown();
    return ok;
  }

  /** Platform layers register uninstall callbacks for their integrations. */
  onClose(fn: () => void): void { this.teardowns.push(fn); }

  private shutdown(): void {
    for (const fn of this.teardowns.splice(0)) { try { fn(); } catch { /* ignore */ } }
    try { this._transport?.close(); } catch { /* ignore */ }
    this.active = false;
    this.opts = null;
    this.crumbs = [];
    this.scopes = [new Scope()];
  }

  private log(...a: unknown[]): void { debugLog(this.opts?.debug === true, ...a); }

  private base(type: 'error' | 'message', level: Level, ctx: CaptureContext): Item {
    const o = this.opts as NazarOptions;
    const scope = this.scope;
    const item: Item = {
      type,
      id: uuid4(this.random),
      ts: iso(this.clock.now()),
      level: LEVELS.has(level) ? level : 'error'
    };
    if (typeof ctx.handled === 'boolean') item.handled = ctx.handled;
    if (o.platform) item.platform = o.platform;
    if (o.environment) item.environment = o.environment;
    const rel = cleanRelease(o.release);
    if (rel) item.release = rel;
    if (o.device) item.device = { ...o.device };
    if (scope.user) item.user = { id: scope.user.id };
    const screen = ctx.screen ?? scope.screen;
    if (screen) item.screen = screen;
    const tags = { ...scope.tags, ...(ctx.tags ?? {}) };
    if (Object.keys(tags).length > 0) {
      item.tags = {};
      for (const [k, v] of Object.entries(tags)) item.tags[k] = safeString(v);
    }
    if (this.crumbs.length > 0) item.breadcrumbs = this.crumbs.map((b) => ({ ...b }));
    const fp = ctx.fingerprint ?? scope.fingerprint;
    if (fp && fp.length > 0) item.fingerprint = fp.map(String);
    return item;
  }

  private process(item: Item): string | undefined {
    const o = this.opts as NazarOptions;
    const fatal = item.level === 'fatal';
    const rate = typeof o.sampleRate === 'number' ? o.sampleRate : 1;
    if (!fatal && rate < 1 && !(this.random() < rate)) return undefined;

    let out: Item | null = item;
    if (o.beforeSend) {
      try { out = o.beforeSend(item); }
      catch (e) { this.log('beforeSend threw; sending the event unchanged', e); out = item; }
      if (!out) return undefined;
    }
    // On-device redaction with the exact rules ingest uses, then the schema size limits.
    const clean = fitItem(scrubItem(out));
    try { validateItem(JSON.parse(JSON.stringify(clean))); }
    catch (e) { this.log('dropping an event that does not match protocol v1', e); return undefined; }

    const q = this.queue as PersistentQueue;
    q.push(clean, fatal, dedupeKey(clean), this.clock.now());
    this._transport?.schedule();
    return clean.id;
  }
}

function cleanRelease(r: Release | undefined): Release | undefined {
  if (!r || !r.version) return undefined;
  const out: Release = { version: String(r.version) };
  if (r.build) out.build = String(r.build);
  if (r.bundle) out.bundle = String(r.bundle);
  if (r.channel) out.channel = String(r.channel);
  return out;
}

export function dedupeKey(item: Item): string {
  const ex = item.exception;
  const f = ex?.frames?.[0];
  const top = f ? `${f.fn ?? ''}|${f.file ?? ''}|${f.line ?? ''}|${f.col ?? ''}` : '';
  return `${item.type}\u0000${ex ? ex.type + ': ' + (ex.value ?? '') : item.message ?? ''}\u0000${top}`;
}
