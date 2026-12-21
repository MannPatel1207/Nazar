import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { uploadSourcemaps, parseArgs, findMaps } from '../nazar.mjs';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'nazar-cli-'));
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'index.android.bundle.map'), '{"version":3}');
  writeFileSync(join(dir, 'node_modules', 'skip.js.map'), '{}');
  writeFileSync(join(dir, 'index.android.bundle'), 'x');
  return dir;
}

test('finds maps, skips node_modules', () => {
  const found = findMaps([fixture()]);
  assert.equal(found.length, 1);
  assert.match(found[0], /index\.android\.bundle\.map$/);
});

test('uploads with bearer token from env and the right query', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), auth: init.headers.authorization }); return new Response('{}', { status: 200 }); };
  const n = await uploadSourcemaps(parseArgs(['--url', 'https://app.example', '--project', 'p_1', '--release', '0193', fixture()]), { fetchImpl, log: () => {}, env: { NAZAR_TOKEN: 'nz_tok_abc' } });
  assert.equal(n, 1);
  assert.equal(calls[0].url, 'https://app.example/api/debug-files?projectId=p_1&release=0193&name=index.android.bundle.map');
  assert.equal(calls[0].auth, 'Bearer nz_tok_abc');
});

test('refuses without a token, over plain http, or on server error', async () => {
  const opts = parseArgs(['--url', 'https://app.example', '--project', 'p', '--release', 'r', fixture()]);
  await assert.rejects(uploadSourcemaps(opts, { env: {} }), /NAZAR_TOKEN/);
  await assert.rejects(uploadSourcemaps({ ...opts, url: 'http://evil.example' }, { env: { NAZAR_TOKEN: 'nz_tok_x' } }), /https/);
  const fail = async () => new Response('forbidden', { status: 403 });
  await assert.rejects(uploadSourcemaps(opts, { fetchImpl: fail, log: () => {}, env: { NAZAR_TOKEN: 'nz_tok_x' } }), /HTTP 403/);
});
