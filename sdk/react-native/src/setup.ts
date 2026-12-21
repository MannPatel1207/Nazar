// React Native layer, with every RN API injected so it can be tested in plain Node.
// index.ts supplies the real `react-native` modules.

import { NazarClient, SDK_VERSION, instrumentFetch, safe } from '../../core/src/index.ts';
import type { FetchLike, NazarOptions, QueueStorage, Release } from '../../core/src/index.ts';

export interface ErrorUtilsLike {
  getGlobalHandler(): ((error: unknown, isFatal?: boolean) => void) | undefined;
  setGlobalHandler(handler: (error: unknown, isFatal?: boolean) => void): void;
}
export interface AppStateLike {
  currentState?: string | null;
  addEventListener(type: 'change', fn: (state: string) => void): { remove(): void } | undefined;
}
export interface PlatformLike { OS?: string; Version?: string | number }
export interface RejectionTrackerOptions {
  allRejections: boolean;
  onUnhandled: (id: number, rejection: unknown) => void;
  onHandled: (id: number) => void;
}
export interface HermesLike {
  hasPromise?(): boolean;
  enablePromiseRejectionTracker?(opts: RejectionTrackerOptions): void;
}

/** The React Native pieces the SDK uses. index.ts fills these from `react-native`. */
export interface RNDeps {
  errorUtils?: ErrorUtilsLike;
  appState?: AppStateLike;
  platform?: PlatformLike;
  hermes?: HermesLike;
  /** `require('promise/setimmediate/rejection-tracking')`, used when Hermes tracking is unavailable. */
  rejectionTracking?: { enable(opts: RejectionTrackerOptions): void; disable?(): void };
  /** Object whose `fetch` gets HTTP breadcrumbs. Default globalThis. */
  global?: Record<string, any>;
}

export interface ReactNativeOptions extends Omit<NazarOptions, 'platform' | 'sdk' | 'release'> {
  release?: Release;
  /**
   * Returns the running OTA bundle id, e.g. `() => HotUpdater.getBundleId()`.
   * Used as release.bundle unless release.bundle is set.
   */
  getBundleId?: () => string | null | undefined;
  captureGlobalErrors?: boolean;
  captureUnhandledRejections?: boolean;
  httpBreadcrumbs?: boolean;
  appStateBreadcrumbs?: boolean;
}

/** Adapter for react-native-mmkv (or anything with getString/set). */
export function mmkvStorage(mmkv: { getString(key: string): string | undefined | null; set(key: string, value: string): void }): QueueStorage {
  return { get: (k) => mmkv.getString(k) ?? null, set: (k, v) => mmkv.set(k, v) };
}

export function setupReactNative(client: NazarClient, options: ReactNativeOptions, deps: RNDeps = {}): boolean {
  const g = deps.global ?? (globalThis as Record<string, any>);
  const { getBundleId, captureGlobalErrors, captureUnhandledRejections, httpBreadcrumbs, appStateBreadcrumbs, ...core } = options;

  let release = options.release ? { ...options.release } : undefined;
  if (release && !release.bundle && getBundleId) {
    try { const b = getBundleId(); if (b) release.bundle = String(b); } catch { /* ignore */ }
  }
  const device: NazarOptions['device'] = { ...(options.device ?? {}) };
  try {
    if (!device.os && deps.platform?.OS) device.os = String(deps.platform.OS);
    if (!device.osv && deps.platform?.Version !== undefined) device.osv = String(deps.platform.Version);
  } catch { /* ignore */ }

  const origFetch: FetchLike | undefined = options.fetch ?? (typeof g.fetch === 'function' ? g.fetch.bind(g) : undefined);
  const ok = client.init({
    ...core,
    release,
    fetch: origFetch,
    device: Object.keys(device).length ? device : undefined,
    platform: 'react-native',
    sdk: { name: 'nazar.react-native', version: SDK_VERSION }
  });
  if (!ok) return false;

  // Global JS error handler: persist (synchronously, inside capture) before calling the previous
  // handler, which for fatals tears the app down.
  const eu = deps.errorUtils;
  if (captureGlobalErrors !== false && eu && typeof eu.setGlobalHandler === 'function') {
    let prev: ((e: unknown, f?: boolean) => void) | undefined;
    try { prev = eu.getGlobalHandler?.(); } catch { prev = undefined; }
    const handler = (error: unknown, isFatal?: boolean) => {
      try {
        client.captureException(error, { level: isFatal ? 'fatal' : 'error', handled: false, tags: { mechanism: 'onerror' } });
        void client.flush({ timeoutMs: 2000 });
      } catch { /* never block the previous handler */ }
      if (typeof prev === 'function') prev(error, isFatal);
    };
    eu.setGlobalHandler(handler);
    client.onClose(() => { try { if (eu.getGlobalHandler?.() === handler && prev) eu.setGlobalHandler(prev); } catch { /* ignore */ } });
  }

  if (captureUnhandledRejections !== false) {
    const tracker: RejectionTrackerOptions = {
      allRejections: true,
      onUnhandled: safe((_id: number, rejection: unknown) => {
        client.captureException(rejection, { level: 'error', handled: false, tags: { mechanism: 'unhandledrejection' } });
      }),
      onHandled: () => {}
    };
    try {
      const h = deps.hermes;
      if (h && typeof h.enablePromiseRejectionTracker === 'function' && (typeof h.hasPromise !== 'function' || h.hasPromise())) {
        h.enablePromiseRejectionTracker(tracker);
      } else if (deps.rejectionTracking && typeof deps.rejectionTracking.enable === 'function') {
        deps.rejectionTracking.enable(tracker);
        const rt = deps.rejectionTracking;
        client.onClose(() => { try { rt.disable?.(); } catch { /* ignore */ } });
      }
    } catch { /* ignore */ }
  }

  if (httpBreadcrumbs !== false) {
    try { client.onClose(instrumentFetch(g, client)); } catch { /* ignore */ }
  }

  const app = deps.appState;
  if (appStateBreadcrumbs !== false && app && typeof app.addEventListener === 'function') {
    try {
      let last = app.currentState ?? undefined;
      const sub = app.addEventListener('change', safe((state: string) => {
        if (state === last) return;
        client.addBreadcrumb({ k: 'app', m: `${last ?? '?'} -> ${state}` });
        last = state;
        if (state === 'background' || state === 'inactive') void client.flush({ timeoutMs: 5000 });
      }));
      client.onClose(() => { try { sub?.remove(); } catch { /* ignore */ } });
    } catch { /* ignore */ }
  }
  return true;
}
