// PII scrubbing. The same rules run on the device (SDK) and again at ingest.
// Patterns are written without nested ambiguous quantifiers, and inputs are bounded by the
// envelope limits, so scrubbing stays linear (no ReDoS).

import type { Item } from './envelope.ts';

// Verhoeff checksum, used by Aadhaar numbers. Checking it avoids redacting ordinary 12-digit ids.
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]
];
export function verhoeffValid(digits: string): boolean {
  let c = 0;
  const n = digits.length;
  for (let i = 0; i < n; i++) c = D[c][P[i % 8][digits.charCodeAt(n - 1 - i) - 48]];
  return c === 0;
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

const onlyDigits = (s: string) => s.replace(/\D/g, '');

const RULES: [RegExp, string | ((m: string, ...g: string[]) => string)][] = [
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '[token]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [token]'],
  [/([?&](?:token|access_token|refresh_token|api_key|apikey|key|password|secret|otp|sig|signature)=)[^&\s#]+/gi, '$1[redacted]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[email]'],
  [/(?<![\w.])[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9]{1,63}\b/g, '[upi]'],
  [/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, (m) => {
    const d = onlyDigits(m);
    return d.length >= 13 && d.length <= 19 && luhnValid(d) ? '[card]' : m;
  }],
  [/(?<!\d)[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?!\d)/g, (m) => (verhoeffValid(onlyDigits(m)) ? '[aadhaar]' : m)],
  [/(?<![\w+])(?:\+91[ -]?|91[ -]|0)?[6-9]\d{4}[ -]?\d{5}(?!\d)/g, '[phone]'],
  [/\b[A-Z]{3}[ABCFGHLJPTK][A-Z]\d{4}[A-Z]\b/g, '[pan]'],
  [/\b(otp|one[- ]time (?:password|code)|verification code|pin)\b([^0-9\n]{0,12})\d{4,8}\b/gi, '$1$2[otp]']
];

export function scrubString(input: string): string {
  let s = input;
  for (const [re, rep] of RULES) s = s.replace(re, rep as never);
  return s;
}

// Scrubs every free-text field of an item. Identifiers we need (event id, release,
// user id chosen by the customer, frame file names) are left alone.
export function scrubItem(item: Item): Item {
  const out: Item = { ...item };
  if (item.exception) {
    out.exception = { ...item.exception };
    if (item.exception.value !== undefined) out.exception.value = scrubString(item.exception.value);
    if (item.exception.stack !== undefined) out.exception.stack = scrubString(item.exception.stack);
  }
  if (item.message !== undefined) out.message = scrubString(item.message);
  if (item.screen !== undefined) out.screen = scrubString(item.screen);
  if (item.tags) {
    out.tags = {};
    for (const [k, v] of Object.entries(item.tags)) out.tags[k] = scrubString(v);
  }
  if (item.breadcrumbs) out.breadcrumbs = item.breadcrumbs.map((b) => ({ ...b, m: scrubString(b.m) }));
  return out;
}
