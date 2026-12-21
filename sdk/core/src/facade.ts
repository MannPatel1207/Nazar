// The `Nazar` object each platform exports: a singleton facade over one NazarClient whose
// methods are safe to call before init (they do nothing) and never throw.

import { NazarClient } from './client.ts';
import type { Scope } from './scope.ts';
import type { BreadcrumbInput, CaptureContext, FlushOptions, Level } from './types.ts';

export interface NazarApi<O> {
  init(options: O): NazarClient;
  captureException(err: unknown, ctx?: CaptureContext): string | undefined;
  captureMessage(message: string, level?: Level, ctx?: CaptureContext): string | undefined;
  addBreadcrumb(crumb: BreadcrumbInput): void;
  setUser(user: { id: string | number } | null): void;
  setTag(key: string, value: string): void;
  setScreen(name: string | null | undefined): void;
  withScope<T>(fn: (scope: Scope) => T): T | undefined;
  flush(opts?: FlushOptions | number): Promise<boolean>;
  close(timeoutMs?: number): Promise<boolean>;
  getClient(): NazarClient;
}

export function createNazarApi<O>(setup: (client: NazarClient, options: O) => void): NazarApi<O> {
  let client = new NazarClient();
  return {
    init(options: O) {
      try {
        if (client.enabled) { void client.close(0); client = new NazarClient(); }
        setup(client, options);
      } catch { /* never throw into the app */ }
      return client;
    },
    captureException: (err, ctx) => client.captureException(err, ctx),
    captureMessage: (m, level, ctx) => client.captureMessage(m, level, ctx),
    addBreadcrumb: (c) => client.addBreadcrumb(c),
    setUser: (u) => { try { client.setUser(u); } catch { /* ignore */ } },
    setTag: (k, v) => { try { client.setTag(k, v); } catch { /* ignore */ } },
    setScreen: (n) => { try { client.setScreen(n); } catch { /* ignore */ } },
    withScope: (fn) => client.withScope(fn),
    flush: (o) => client.flush(o),
    close: (t) => client.close(t),
    getClient: () => client
  };
}
