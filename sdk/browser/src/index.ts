// @nazar/browser — MIT licensed. Thin web layer over the Nazar core: global error hooks,
// HTTP/console/navigation breadcrumbs, localStorage queue and unload flushing.

import {
  NazarClient, SDK_VERSION, createNazarApi, describeUrl, instrumentConsole, instrumentFetch, instrumentXhr, safe
} from '../../core/src/index.ts';
import type { FetchLike, NazarOptions, QueueStorage } from '../../core/src/index.ts';

export * from '../../core/src/index.ts';

export interface BrowserOptions extends Omit<NazarOptions, 'platform' | 'sdk'> {
  /** Integrations, all on by default. */
  captureGlobalErrors?: boolean;
  httpBreadcrumbs?: boolean;
  consoleBreadcrumbs?: boolean;
  navigationBreadcrumbs?: boolean;
  /** For tests: the window-like object to instrument. Default globalThis. */
  window?: Record<string, any>;
}

/** localStorage-backed queue storage; undefined when localStorage is unavailable. */
export function localStorageAdapter(win: Record<string, any> = globalThis as Record<string, any>): QueueStorage | undefined {
  try {
    const ls = win.localStorage;
    if (!ls) return undefined;
    const probe = '__nazar_probe';
    ls.setItem(probe, '1');
    ls.removeItem(probe);
    return {
      get: (k) => { try { return ls.getItem(k); } catch { return null; } },
      // Errors (quota) propagate to the queue, which sheds old items or falls back to memory.
      set: (k, v) => { ls.setItem(k, v); }
    };
  } catch {
    return undefined;
  }
}

function pathOf(loc: unknown): string {
  try {
    const l = loc as { pathname?: string };
    return l && typeof l.pathname === 'string' ? l.pathname : '';
  } catch { return ''; }
}

export function setupBrowser(client: NazarClient, options: BrowserOptions): boolean {
  const win = options.window ?? (globalThis as Record<string, any>);
  const nav = win.navigator ?? {};
  const conn = nav.connection;
  const device: NazarOptions['device'] = {};
  try {
    if (conn && typeof conn.effectiveType === 'string') device.net = conn.effectiveType;
    if (conn && typeof conn.saveData === 'boolean') device.lowData = conn.saveData;
  } catch { /* ignore */ }

  // The SDK sends with the fetch captured before it wraps window.fetch, so its own requests
  // never produce breadcrumbs or errors.
  const origFetch: FetchLike | undefined = options.fetch ?? (typeof win.fetch === 'function' ? win.fetch.bind(win) : undefined);
  const { window: _w, captureGlobalErrors, httpBreadcrumbs, consoleBreadcrumbs, navigationBreadcrumbs, ...core } = options;
  const ok = client.init({
    ...core,
    storage: options.storage ?? localStorageAdapter(win),
    fetch: origFetch,
    device: options.device ?? (Object.keys(device).length ? device : undefined),
    platform: 'web',
    sdk: { name: 'nazar.web', version: SDK_VERSION }
  });
  if (!ok) return false;

  const listen = (target: any, type: string, fn: (e: any) => void) => {
    if (!target || typeof target.addEventListener !== 'function') return;
    const h = safe(fn);
    target.addEventListener(type, h);
    client.onClose(() => { try { target.removeEventListener(type, h); } catch { /* ignore */ } });
  };

  if (captureGlobalErrors !== false) {
    listen(win, 'error', (e: any) => {
      // Resource load errors (img/script) bubble as plain Events without .message: skip them.
      if (!e || (e.error === undefined && typeof e.message !== 'string')) return;
      const err = e.error ?? { name: 'Error', message: String(e.message ?? 'Script error'), stack: e.filename ? `Error\n    at ${e.filename}:${e.lineno ?? 0}:${e.colno ?? 0}` : undefined };
      client.captureException(err, { level: 'error', handled: false, tags: { mechanism: 'onerror' } });
    });
    listen(win, 'unhandledrejection', (e: any) => {
      client.captureException(e?.reason, { level: 'error', handled: false, tags: { mechanism: 'unhandledrejection' } });
    });
  }

  const origin = (() => { try { return String(win.location?.origin ?? ''); } catch { return ''; } })() || undefined;
  if (httpBreadcrumbs !== false) {
    try { client.onClose(instrumentFetch(win, client, { origin })); } catch { /* ignore */ }
    try { client.onClose(instrumentXhr(win.XMLHttpRequest, client, { origin })); } catch { /* ignore */ }
  }
  if (consoleBreadcrumbs !== false) {
    try { client.onClose(instrumentConsole(win.console, client)); } catch { /* ignore */ }
  }
  if (navigationBreadcrumbs !== false) {
    let last = pathOf(win.location);
    const navTo = (to: string) => {
      if (to === last) return;
      client.addBreadcrumb({ k: 'nav', m: `${last || '/'} -> ${to || '/'}` });
      last = to;
    };
    const hist = win.history;
    if (hist) {
      for (const method of ['pushState', 'replaceState']) {
        const orig = hist[method];
        if (typeof orig !== 'function') continue;
        const wrapped = function (this: unknown, ...args: unknown[]) {
          const r = orig.apply(this, args);
          safe(() => {
            const url = args[2];
            navTo(url !== undefined && url !== null ? describeUrl(new URL(String(url), String(win.location?.href ?? 'http://x/')).pathname) : pathOf(win.location));
          })();
          return r;
        };
        hist[method] = wrapped;
        client.onClose(() => { if (hist[method] === wrapped) hist[method] = orig; });
      }
    }
    listen(win, 'popstate', () => navTo(pathOf(win.location)));
  }

  // Page is going away (or into the background on mobile): send with keepalive.
  const flushOnHide = () => { void client.flush({ keepalive: true }); };
  listen(win, 'pagehide', flushOnHide);
  listen(win.document, 'visibilitychange', () => {
    if (win.document?.visibilityState === 'hidden') flushOnHide();
  });
  return true;
}

export const Nazar = createNazarApi<BrowserOptions>((client, options) => { setupBrowser(client, options); });
export default Nazar;
