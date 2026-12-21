// Public types of the Nazar core. Platform-agnostic: nothing here refers to DOM or React Native
// types, so the Rust/WASM core (ADR 0003) can later implement the same surface.

import type { Breadcrumb, Frame, Item, Level, Platform } from '../../../packages/shared/src/envelope.ts';

export type { Breadcrumb, Frame, Item, Level, Platform };

export type BreadcrumbKind = Breadcrumb['k'];

export interface Release {
  version: string;
  build?: string;
  /** OTA bundle id, e.g. from hot-updater's HotUpdater.getBundleId(). */
  bundle?: string;
  channel?: string;
}

export interface Device { os?: string; osv?: string; model?: string; net?: string; lowData?: boolean }

/** Synchronous key/value storage used for the persistent event queue. */
export interface QueueStorage {
  get(key: string): string | null | undefined;
  set(key: string, value: string): void;
}

export interface HttpResponseLike { status: number; headers: { get(name: string): string | null } }
export interface HttpRequestInit {
  method: 'POST';
  headers: Record<string, string>;
  body: string | Uint8Array;
  keepalive?: boolean;
}
export type FetchLike = (url: string, init: HttpRequestInit) => Promise<HttpResponseLike>;

/** Injectable clock and timers. Tests use a fake one; the default uses the global timers. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface NazarOptions {
  /** Public ingest key (nz_pub_…). Safe to ship in an app. */
  key: string;
  /** Project id; requests go to `${endpoint}/api/${projectId}/events`. */
  projectId: string;
  /** Ingest base URL. Default https://in.ingest.nazar.dev */
  endpoint?: string;
  environment?: string;
  release?: Release;
  /** 0..1, applied to non-fatal events. Fatal events are always kept. Default 1. */
  sampleRate?: number;
  /** Last chance to change or drop an event. Runs before on-device scrubbing. */
  beforeSend?: (item: Item) => Item | null;
  /** Default true. When false the SDK installs nothing and sends nothing. */
  enabled?: boolean;
  /** Default 30, at most 100. */
  maxBreadcrumbs?: number;
  /** Sent as X-App-Bundle so ingest can enforce the app allowlist. */
  appBundleId?: string;
  /** Persistent queue storage. Default: in memory. */
  storage?: QueueStorage;
  /** HTTP function used for delivery. Default: global fetch. */
  fetch?: FetchLike;
  /** Log SDK-internal problems to the console. Default false. */
  debug?: boolean;

  // Set by platform layers; apps normally leave these alone.
  platform?: Platform;
  sdk?: { name: string; version: string };
  device?: Device;
  clock?: Clock;
  random?: () => number;
}

export interface CaptureContext {
  level?: Level;
  handled?: boolean;
  tags?: Record<string, string>;
  fingerprint?: string[];
  screen?: string;
}

export interface BreadcrumbInput { k?: BreadcrumbKind; m: string; t?: string }

export interface FlushOptions {
  /** Resolve with false if not done after this many ms (delivery continues in the background). */
  timeoutMs?: number;
  /** Use fetch keepalive (page unload). Bodies over 64 KB are not sent with keepalive. */
  keepalive?: boolean;
}
