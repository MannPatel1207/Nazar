// Secrets at rest (alert channel configs, MCP tokens) are AES-GCM encrypted with ENC_KEY and never
// returned to the browser after saving: only a short hint (last 4 characters).

import { decryptSecret, encryptSecret } from '../../../../../packages/stores/src/index.ts';
import { getDeps } from './deps.ts';

export async function seal(plain: string): Promise<string> {
  return encryptSecret((await getDeps()).encKey, plain);
}

export async function hintOf(enc: string | null, pick: (plain: string) => string = (s) => s): Promise<string> {
  if (!enc) return '';
  try {
    const v = pick(await decryptSecret((await getDeps()).encKey, enc));
    return v.length <= 4 ? '••••' : '••••' + v.slice(-4);
  } catch {
    return '(unreadable: ENC_KEY changed?)';
  }
}

export function lastFour(v: string): string {
  return v.length <= 4 ? '••••' : '••••' + v.slice(-4);
}
