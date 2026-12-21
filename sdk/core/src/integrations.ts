// Platform-neutral integration helpers shared by the browser and React Native layers.
// They work on a structural "global" object so the core needs no DOM or RN types.

import type { NazarClient } from './client.ts';
import { describeUrl } from './util.ts';

type AnyFn = (...a: any[]) => any;

/** Runs fn, swallowing anything it throws. Every integration callback goes through this. */
export function safe<A extends unknown[]>(fn: (...a: A) => void): (...a: A) => void {
  return (...a: A) => { try { fn(...a); } catch { /* the SDK never throws into the app */ } };
}

function requestInfo(input: unknown, init: { method?: string } | undefined): { method: string; url: string } {
  let url = '';
  let method = init?.method;
  if (typeof input === 'string') url = input;
  else if (input && typeof input === 'object') {
    const r = input as { url?: unknown; href?: unknown; method?: unknown };
    url = typeof r.url === 'string' ? r.url : typeof r.href === 'string' ? r.href : String(input);
    if (!method && typeof r.method === 'string') method = r.method;
  }
  return { method: (method ?? 'GET').toUpperCase(), url };
}

export interface HttpCrumbOptions {
  /** Origin to strip from same-origin URLs (browser). */
  origin?: string;
  now?: () => number;
}

/**
 * Wraps target.fetch to record `GET /path 200 123ms` breadcrumbs (query string removed).
 * Requests to the Nazar endpoint are not recorded. Returns an uninstall function.
 */
export function instrumentFetch(target: Record<string, any>, client: NazarClient, o: HttpCrumbOptions = {}): () => void {
  const orig = target.fetch as AnyFn | undefined;
  if (typeof orig !== 'function') return () => {};
  const now = o.now ?? (() => client.now());
  const wrapped = function (input: unknown, init?: { method?: string }) {
    let info: { method: string; url: string } | null = null;
    let start = 0;
    try {
      info = requestInfo(input, init);
      if (info.url.startsWith(client.endpoint)) info = null;
      start = now();
    } catch { info = null; }
    const p = orig.call(target, input, init);
    if (!info) return p;
    const rec = (status: string) => safe(() => {
      const i = info as { method: string; url: string };
      client.addBreadcrumb({ k: 'http', m: `${i.method} ${describeUrl(i.url, o.origin)} ${status} ${Math.max(0, Math.round(now() - start))}ms` });
    })();
    try {
      (p as Promise<{ status?: number }>).then(
        (res) => rec(String(res && typeof res.status === 'number' ? res.status : '?')),
        () => rec('failed')
      );
    } catch { /* not a promise */ }
    return p;
  };
  target.fetch = wrapped;
  return () => { if (target.fetch === wrapped) target.fetch = orig; };
}

/** Wraps XMLHttpRequest.prototype open/send for the same breadcrumbs. Returns an uninstall function. */
export function instrumentXhr(XHR: { prototype: Record<string, any> } | undefined, client: NazarClient, o: HttpCrumbOptions = {}): () => void {
  if (!XHR || !XHR.prototype) return () => {};
  const proto = XHR.prototype;
  const origOpen = proto.open as AnyFn;
  const origSend = proto.send as AnyFn;
  if (typeof origOpen !== 'function' || typeof origSend !== 'function') return () => {};
  const now = o.now ?? (() => client.now());
  const KEY = '__nazar';
  proto.open = function (this: Record<string, any>, method: unknown, url: unknown, ...rest: unknown[]) {
    try { this[KEY] = { method: String(method ?? 'GET').toUpperCase(), url: String(url ?? '') }; } catch { /* ignore */ }
    return origOpen.call(this, method, url, ...rest);
  };
  proto.send = function (this: Record<string, any>, ...args: unknown[]) {
    try {
      const info = this[KEY] as { method: string; url: string } | undefined;
      if (info && !info.url.startsWith(client.endpoint) && typeof this.addEventListener === 'function') {
        const start = now();
        this.addEventListener('loadend', safe(() => {
          const status = this.status ? String(this.status) : 'failed';
          client.addBreadcrumb({ k: 'http', m: `${info.method} ${describeUrl(info.url, o.origin)} ${status} ${Math.max(0, Math.round(now() - start))}ms` });
        }));
      }
    } catch { /* ignore */ }
    return origSend.apply(this, args);
  };
  return () => {
    if (proto.open !== origOpen) proto.open = origOpen;
    if (proto.send !== origSend) proto.send = origSend;
  };
}

/** Records console.warn / console.error calls as breadcrumbs. Returns an uninstall function. */
export function instrumentConsole(con: Record<string, any> | undefined, client: NazarClient): () => void {
  if (!con) return () => {};
  const undo: (() => void)[] = [];
  for (const level of ['warn', 'error']) {
    const orig = con[level] as AnyFn | undefined;
    if (typeof orig !== 'function') continue;
    let busy = false;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      if (!busy) {
        busy = true;
        try {
          const m = args.map((a) => {
            if (typeof a === 'string') return a;
            if (a instanceof Error) return `${a.name}: ${a.message}`;
            try { return JSON.stringify(a); } catch { return String(a); }
          }).join(' ');
          client.addBreadcrumb({ k: 'console', m: `[${level}] ${m}` });
        } catch { /* ignore */ }
        busy = false;
      }
      return orig.apply(this, args);
    };
    con[level] = wrapped;
    undo.push(() => { if (con[level] === wrapped) con[level] = orig; });
  }
  return () => undo.forEach((f) => f());
}
