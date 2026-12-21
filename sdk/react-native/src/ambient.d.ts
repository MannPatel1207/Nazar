// Minimal ambient types so the SDK builds without react / react-native installed.
// Apps have the real packages (peer dependencies); emitted .d.ts files import their real types.
declare module 'react-native' {
  export const AppState: unknown;
  export const Platform: unknown;
}
declare module 'react' {
  export const Component: new (props: any) => any;
  export type ReactNode = unknown;
  export type ComponentType<P> = new (props: P) => any;
}
