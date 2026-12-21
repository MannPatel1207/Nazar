// JS stack string parsing. Supports:
//   V8 / Chrome / Node:  "    at fn (file:line:col)", "    at file:line:col", "at async fn (...)"
//   Hermes:              "    at fn (address at file:line:col)", "at fn (native)"
//   Firefox / Safari:    "fn@file:line:col", "@file:line:col", "fn@[native code]"
// frames[0] is the innermost frame (where the error was thrown), as protocol v1 requires.

import type { Frame } from './types.ts';

const MAX_LINES = 400;

// Files that belong to the runtime or a framework rather than the app.
const NOT_IN_APP = [
  /(^|[\\/])node_modules[\\/]/,
  /^node:/,
  /^internal[\\/]/,
  /^native$/,
  /\[native code\]/,
  /^<anonymous>$/,
  /react-native[\\/]Libraries[\\/]/,
  /(^|[\\/])react-dom(\.[a-z]+)*\.js$/,
  /(^|[\\/])(react|scheduler|react-jsx-runtime)\.(production|development|profiling)(\.min)?\.js$/,
  /webpack[\\/](bootstrap|runtime)/,
  /^webpack-internal:\/\/\/\.\/node_modules/,
  /[\\/]@nazar[\\/]/
];

export function isInApp(file: string | undefined): boolean {
  if (!file) return false;
  return !NOT_IN_APP.some((re) => re.test(file));
}

const LOC = /^(.*?):(\d+)(?::(\d+))?$/;

function frame(fn: string | undefined, loc: string | undefined): Frame | null {
  const f: Frame = {};
  if (fn) {
    fn = fn.trim();
    if (fn.startsWith('async ')) fn = fn.slice(6);
    if (fn && fn !== '<anonymous>' && fn !== '?' && fn !== 'anonymous') f.fn = fn;
  }
  if (loc !== undefined) {
    loc = loc.trim();
    if (loc.startsWith('address at ')) loc = loc.slice(11);
    // V8 eval frames: "eval at outer (file:1:2), <anonymous>:3:4" -> the outer location
    if (loc.startsWith('eval at ')) {
      const inner = /\(([^()]*?):(\d+):(\d+)\)/.exec(loc);
      if (inner) loc = `${inner[1]}:${inner[2]}:${inner[3]}`;
    }
    const m = LOC.exec(loc);
    if (m) {
      f.file = m[1];
      f.line = Number(m[2]);
      if (m[3] !== undefined) f.col = Number(m[3]);
    } else if (loc) {
      f.file = loc; // "native", "[native code]", "<anonymous>"
    }
  }
  if (f.fn === undefined && f.file === undefined) return null;
  f.inApp = isInApp(f.file);
  return f;
}

function parseAtLine(line: string): Frame | null {
  const rest = line.slice(3).trim();
  // "fn (loc)" — the location is inside the last balanced parentheses at the end of the line.
  if (rest.endsWith(')')) {
    const open = rest.indexOf(' (');
    if (open > 0) return frame(rest.slice(0, open), rest.slice(open + 2, -1));
  }
  return frame(undefined, rest);
}

function parseAtSign(line: string): Frame | null {
  const at = line.indexOf('@');
  if (at < 0) return null;
  const fn = line.slice(0, at);
  const loc = line.slice(at + 1);
  if (!LOC.test(loc) && !/^\[native code\]$/.test(loc)) return null;
  return frame(fn, loc);
}

export function parseStack(stack: string | undefined | null): Frame[] {
  if (typeof stack !== 'string' || stack.length === 0) return [];
  const lines = stack.split('\n', MAX_LINES).map((l) => l.trim()).filter((l) => l.length > 0);
  const v8 = lines.some((l) => l.startsWith('at '));
  const out: Frame[] = [];
  for (const line of lines) {
    let f: Frame | null = null;
    try {
      if (v8) { if (line.startsWith('at ')) f = parseAtLine(line); }
      else f = parseAtSign(line);
    } catch { f = null; }
    if (f) out.push(f);
  }
  return out;
}
