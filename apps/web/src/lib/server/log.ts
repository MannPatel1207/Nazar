// Structured one-line logs. Never log secrets, tokens or event payloads.
export function log(msg: string, data?: Record<string, unknown>): void {
  if (process.env.NAZAR_QUIET === '1') return;
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...data }));
}
