// @nazar/node — MIT licensed. Process-level crash capture and an Express error middleware.

import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { NazarClient, SDK_VERSION, createNazarApi } from '../../core/src/index.ts';
import type { NazarApi, NazarOptions, QueueStorage } from '../../core/src/index.ts';

export * from '../../core/src/index.ts';

/** The parts of `process` the handlers use (injectable for tests). */
export interface ProcessLike {
  on(event: string, fn: (...a: any[]) => void): unknown;
  off?(event: string, fn: (...a: any[]) => void): unknown;
  removeListener?(event: string, fn: (...a: any[]) => void): unknown;
  listenerCount(event: string): number;
  exit(code?: number): void;
  exitCode?: number | string | undefined;
  execArgv?: string[];
  env?: Record<string, string | undefined>;
  platform?: string;
  version?: string;
}

export interface NodeOptions extends Omit<NazarOptions, 'platform' | 'sdk'> {
  /** Install uncaughtException / unhandledRejection handlers. Default true. */
  captureProcessErrors?: boolean;
  /** How long a crash waits for delivery before the process exits. Default 2000 ms. */
  shutdownTimeoutMs?: number;
  /** For tests. Default: the real process. */
  process?: ProcessLike;
  /** Where crash output goes before exit. Default process.stderr. */
  writeErr?: (text: string) => void;
}

/** File-backed queue storage (synchronous, so a crash is on disk before exit). */
export function fileStorage(dir: string): QueueStorage {
  const path = (k: string) => `${dir.replace(/[\\/]+$/, '')}/${k.replace(/[^\w.-]/g, '_')}.json`;
  return {
    get: (k) => { try { return readFileSync(path(k), 'utf8'); } catch { return null; } },
    set: (k, v) => { const p = path(k); writeFileSync(p + '.tmp', v); renameSync(p + '.tmp', p); }
  };
}

type RejectionMode = 'throw' | 'strict' | 'warn' | 'none' | 'warn-with-error-code';

function rejectionMode(proc: ProcessLike): RejectionMode {
  const args = [...(proc.execArgv ?? []), ...String(proc.env?.NODE_OPTIONS ?? '').split(/\s+/)];
  for (const a of args) {
    const m = /^--unhandled-rejections=(\S+)$/.exec(a);
    if (m && ['throw', 'strict', 'warn', 'none', 'warn-with-error-code'].includes(m[1])) return m[1] as RejectionMode;
  }
  return 'throw';
}

function errText(err: unknown): string {
  try {
    if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`;
    return `Uncaught ${typeof err === 'string' ? err : JSON.stringify(err)}`;
  } catch { return 'Uncaught exception'; }
}

/** Installs process handlers. Returns an uninstall function. */
export function installProcessHandlers(client: NazarClient, opts: { process?: ProcessLike; timeoutMs?: number; writeErr?: (s: string) => void } = {}): () => void {
  const proc = opts.process ?? (globalThis as any).process as ProcessLike;
  if (!proc || typeof proc.on !== 'function') return () => {};
  const timeout = opts.timeoutMs ?? 2000;
  const writeErr = opts.writeErr ?? ((s: string) => { try { (globalThis as any).process?.stderr?.write(s); } catch { /* ignore */ } });
  let dying = false;

  const onException = (err: unknown) => {
    // With no other listener Node would print the error and exit with code 1; we do the same
    // after a bounded flush. If the app has its own listener, it owns the decision.
    const onlyUs = proc.listenerCount('uncaughtException') <= 1;
    try { client.captureException(err, { level: 'fatal', handled: false, tags: { mechanism: 'uncaughtException' } }); } catch { /* ignore */ }
    if (!onlyUs) { void client.flush({ timeoutMs: timeout }); return; }
    if (dying) return;
    dying = true;
    const die = () => { writeErr(errText(err) + '\n'); proc.exit(1); };
    client.flush({ timeoutMs: timeout }).then(die, die);
  };

  const onRejection = (reason: unknown) => {
    const mode = rejectionMode(proc);
    const onlyUs = proc.listenerCount('unhandledRejection') <= 1;
    const crashes = onlyUs && (mode === 'throw' || mode === 'strict');
    try {
      client.captureException(reason, { level: crashes ? 'fatal' : 'error', handled: false, tags: { mechanism: 'unhandledRejection' } });
    } catch { /* ignore */ }
    if (!onlyUs) { void client.flush({ timeoutMs: timeout }); return; }
    if (crashes) {
      if (dying) return;
      dying = true;
      const die = () => { writeErr(errText(reason) + '\n'); proc.exit(1); };
      client.flush({ timeoutMs: timeout }).then(die, die);
      return;
    }
    if (mode === 'warn' || mode === 'warn-with-error-code') writeErr(`(node) UnhandledPromiseRejectionWarning: ${errText(reason)}\n`);
    if (mode === 'warn-with-error-code') proc.exitCode = 1;
    void client.flush({ timeoutMs: timeout });
  };

  proc.on('uncaughtException', onException);
  proc.on('unhandledRejection', onRejection);
  return () => {
    const off = (proc.off ?? proc.removeListener)?.bind(proc);
    if (!off) return;
    off('uncaughtException', onException);
    off('unhandledRejection', onRejection);
  };
}

interface ReqLike { method?: string; baseUrl?: string; route?: { path?: unknown }; path?: string }
interface ResLike { statusCode?: number; headersSent?: boolean }

/**
 * Express error middleware. Captures errors that end in a 5xx with the request method and route
 * pattern (e.g. `/orders/:id`); no body, headers or query string. Register after your routes:
 *   app.use(nazarErrorHandler());
 */
export function nazarErrorHandler(getClient: () => NazarClient = () => Nazar.getClient()) {
  return function nazarErrorMiddleware(err: any, req: ReqLike, res: ResLike, next: (e?: unknown) => void): void {
    try {
      const status = Number(err?.status ?? err?.statusCode ?? (res && res.statusCode && res.statusCode >= 400 ? res.statusCode : 500));
      if (!(status >= 400 && status < 500)) {
        const route = req?.route && typeof req.route.path === 'string' ? `${req.baseUrl ?? ''}${req.route.path}` : (req?.path ?? '').split('?')[0];
        getClient().captureException(err, {
          level: 'error',
          handled: false,
          tags: { 'http.method': String(req?.method ?? 'GET').toUpperCase(), 'http.route': route || '/', 'http.status': String(status || 500) }
        });
      }
    } catch { /* never throw into the app */ }
    next(err);
  };
}

export function setupNode(client: NazarClient, options: NodeOptions): boolean {
  const { captureProcessErrors, shutdownTimeoutMs, process: proc, writeErr, ...core } = options;
  const p = proc ?? (globalThis as any).process as ProcessLike | undefined;
  const ok = client.init({
    ...core,
    device: options.device ?? { os: String(p?.platform ?? 'node').slice(0, 32), osv: String(p?.version ?? '').slice(0, 32) || undefined },
    platform: 'node',
    sdk: { name: 'nazar.node', version: SDK_VERSION }
  });
  if (!ok) return false;
  if (captureProcessErrors !== false) {
    client.onClose(installProcessHandlers(client, { process: p, timeoutMs: shutdownTimeoutMs, writeErr }));
  }
  return true;
}

export const Nazar: NazarApi<NodeOptions> & { expressErrorHandler: () => ReturnType<typeof nazarErrorHandler> } = {
  ...createNazarApi<NodeOptions>((client, options) => { setupNode(client, options); }),
  expressErrorHandler: () => nazarErrorHandler()
};
export default Nazar;
