// React Navigation: screen breadcrumbs and the current screen on every item.

import type { NazarClient } from '../../core/src/index.ts';

export interface NavigationRefLike {
  getCurrentRoute(): { name: string } | undefined | null;
  addListener(type: 'state', fn: () => void): (() => void) | { remove(): void } | undefined;
  isReady?(): boolean;
}

/**
 * Call once with your NavigationContainer ref:
 *   const navigationRef = createNavigationContainerRef();
 *   trackNavigation(navigationRef);
 * Returns an unsubscribe function.
 */
export function trackNavigation(ref: NavigationRefLike, getClient: () => NazarClient): () => void {
  let current: string | undefined;
  const update = () => {
    try {
      const client = getClient();
      const name = ref.getCurrentRoute()?.name;
      if (!name || name === current) return;
      client.addBreadcrumb({ k: 'nav', m: current ? `${current} -> ${name}` : name });
      client.setScreen(name);
      current = name;
    } catch { /* never throw */ }
  };
  let unsub: (() => void) | undefined;
  try {
    const r = ref.addListener('state', update);
    unsub = typeof r === 'function' ? r : r && typeof r.remove === 'function' ? () => r.remove() : undefined;
    if (typeof ref.isReady !== 'function' || ref.isReady()) update();
  } catch { /* ignore */ }
  return () => { try { unsub?.(); } catch { /* ignore */ } };
}
