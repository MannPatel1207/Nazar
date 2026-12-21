// NazarErrorBoundary, built from an injected React so this file loads without react installed.

import type { ReactNode } from 'react';
import type { NazarClient } from '../../core/src/index.ts';

export interface ErrorBoundaryProps {
  children?: ReactNode;
  /** Rendered after an error: an element, or a function of { error, resetError }. */
  fallback?: ReactNode | ((p: { error: unknown; resetError: () => void }) => ReactNode);
  onError?: (error: unknown) => void;
}

interface ReactLike { Component: new (props: any) => any }

export function createErrorBoundary(React: ReactLike, getClient: () => NazarClient) {
  const Base = React.Component as new (props: ErrorBoundaryProps) => {
    props: ErrorBoundaryProps;
    state: { error: unknown };
    setState(s: { error: unknown }): void;
  };
  class NazarErrorBoundary extends Base {
    static displayName = 'NazarErrorBoundary';
    state: { error: unknown } = { error: null };

    static getDerivedStateFromError(error: unknown) { return { error }; }

    componentDidCatch(error: unknown) {
      try { getClient().captureException(error, { level: 'error', handled: true, tags: { mechanism: 'error-boundary' } }); }
      catch { /* never throw */ }
      try { this.props.onError?.(error); } catch { /* ignore */ }
    }

    resetError = () => { this.setState({ error: null }); };

    render(): unknown {
      if (this.state.error !== null && this.state.error !== undefined) {
        const fb = this.props.fallback;
        if (typeof fb === 'function') return (fb as (p: { error: unknown; resetError: () => void }) => unknown)({ error: this.state.error, resetError: this.resetError });
        return fb ?? null;
      }
      return this.props.children ?? null;
    }
  }
  return NazarErrorBoundary;
}
