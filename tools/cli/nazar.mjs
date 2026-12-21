#!/usr/bin/env node
// Nazar CLI (zero dependencies, Node 18+). Uploads source maps so stack traces become readable.
//
//   NAZAR_TOKEN=nz_tok_... nazar upload-sourcemaps --url https://app.example --project p_xxx --release 0193 dist/
//
// The token needs the debug-files:write scope (create it in Settings > MCP connections > API tokens).
// It is read from NAZAR_TOKEN only, never from a flag, so it doesn't land in shell history or CI logs.
// --release is the OTA bundle id when the app ships OTA updates, else the app version, matching
// what the SDK sends as release.bundle / release.version.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

const MAX_BYTES = 20 * 1024 * 1024;

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (k === 'dry-run' || k === 'help') out[k] = true;
      else out[k] = argv[++i];
    } else out._.push(a);
  }
  return out;
}

export function findMaps(paths) {
  const found = [];
  const walk = (p, depth) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      if (depth > 8 || basename(p) === 'node_modules') return;
      for (const e of readdirSync(p)) walk(join(p, e), depth + 1);
    } else if (p.endsWith('.map')) found.push(p);
  };
  for (const p of paths) walk(p, 0);
  return found;
}

export async function uploadSourcemaps(opts, { fetchImpl = fetch, log = console.log, env = process.env } = {}) {
  const token = env.NAZAR_TOKEN;
  if (!token || !token.startsWith('nz_tok_')) throw new Error('Set NAZAR_TOKEN to an API token with the debug-files:write scope');
  for (const k of ['url', 'project', 'release']) if (!opts[k]) throw new Error(`--${k} is required`);
  const base = new URL(opts.url);
  if (base.protocol !== 'https:' && base.hostname !== 'localhost' && base.hostname !== '127.0.0.1') throw new Error('--url must use https');
  const files = findMaps(opts._.length ? opts._ : ['.']);
  if (files.length === 0) throw new Error('No .map files found');
  let ok = 0;
  for (const f of files) {
    const size = statSync(f).size;
    if (size > MAX_BYTES) { log(`skip ${f}: larger than 20 MB`); continue; }
    const name = basename(f);
    if (opts['dry-run']) { log(`would upload ${name} (${size} bytes)`); ok++; continue; }
    const u = new URL('/api/debug-files', base);
    u.searchParams.set('projectId', opts.project);
    u.searchParams.set('release', opts.release);
    u.searchParams.set('name', name);
    const res = await fetchImpl(u, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: readFileSync(f) });
    if (!res.ok) throw new Error(`upload ${name} failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    log(`uploaded ${name} (${size} bytes)`);
    ok++;
  }
  return ok;
}

const HELP = `nazar upload-sourcemaps --url <dashboard url> --project <project id> --release <bundle id or version> [--dry-run] <files or folders>
  Token: NAZAR_TOKEN env var (scope debug-files:write).`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const opts = parseArgs(rest);
  if (!cmd || opts.help || cmd === 'help') { console.log(HELP); return; }
  if (cmd !== 'upload-sourcemaps') { console.error(`Unknown command ${cmd}\n${HELP}`); process.exit(2); }
  const n = await uploadSourcemaps(opts);
  console.log(`${n} file(s) done`);
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  main().catch((e) => { console.error(String(e.message ?? e)); process.exit(1); });
}
