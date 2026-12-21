// @nazar/react-native — MIT licensed. Entry point: wires the real `react-native` and `react`
// modules into the injectable setup (setup.ts), which is what the tests exercise.

import { AppState, Platform } from 'react-native';
import * as React from 'react';
import type { ComponentType } from 'react';
import { createNazarApi } from '../../core/src/index.ts';
import type { NazarClient } from '../../core/src/index.ts';
import { setupReactNative } from './setup.ts';
import type { RNDeps, ReactNativeOptions } from './setup.ts';
import { createErrorBoundary } from './boundary.ts';
import type { ErrorBoundaryProps } from './boundary.ts';
import { trackNavigation as track } from './navigation.ts';
import type { NavigationRefLike } from './navigation.ts';

export * from '../../core/src/index.ts';
export { mmkvStorage, setupReactNative } from './setup.ts';
export type { ReactNativeOptions, RNDeps } from './setup.ts';
export type { ErrorBoundaryProps } from './boundary.ts';
export type { NavigationRefLike } from './navigation.ts';

declare const require: (id: string) => any;

function realDeps(): RNDeps {
  const g = globalThis as Record<string, any>;
  let rejectionTracking: RNDeps['rejectionTracking'];
  if (!g.HermesInternal?.enablePromiseRejectionTracker) {
    try { rejectionTracking = require('promise/setimmediate/rejection-tracking'); } catch { rejectionTracking = undefined; }
  }
  return {
    errorUtils: g.ErrorUtils,
    appState: AppState as unknown as RNDeps['appState'],
    platform: Platform as unknown as RNDeps['platform'],
    hermes: g.HermesInternal,
    rejectionTracking,
    global: g
  };
}

export const Nazar = createNazarApi<ReactNativeOptions>((client, options) => { setupReactNative(client, options, realDeps()); });

const current = (): NazarClient => Nazar.getClient();

/** Error boundary that reports render errors and shows `fallback`. */
export const NazarErrorBoundary = createErrorBoundary(React as unknown as { Component: new (p: any) => any }, current) as unknown as ComponentType<ErrorBoundaryProps>;

/** Screen breadcrumbs + current screen on items, for a React Navigation container ref. */
export function trackNavigation(navigationRef: NavigationRefLike): () => void {
  return track(navigationRef, current);
}

export default Nazar;
