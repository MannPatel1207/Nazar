// Local mode (Node only): the whole product runs on one machine with no cloud accounts.
// Postgres = PGlite in <dir>/pg, events = <dir>/events.jsonl, blobs = <dir>/blobs/.
// Used by `npm run dev` in apps/web and by end-to-end tests. Never used in production.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryEvents } from './events.ts';
import { PgStateStore } from './pg-state.ts';
import { pgliteSql } from './sql-adapters.ts';
import type { BlobStore, EventRow } from './types.ts';

export class FsBlobs implements BlobStore {
  private dir: string;
  constructor(dir: string) { this.dir = dir; mkdirSync(dir, { recursive: true }); }
  private path(key: string) {
    if (!/^[A-Za-z0-9!_.*'()/-]{1,512}$/.test(key) || key.includes('..')) throw new Error('bad blob key');
    return join(this.dir, key.replace(/\//g, '__'));
  }
  async put(key: string, d: Uint8Array) { writeFileSync(this.path(key), d); }
  async get(key: string) { const p = this.path(key); return existsSync(p) ? new Uint8Array(readFileSync(p)) : null; }
  async delete(key: string) { rmSync(this.path(key), { force: true }); }
  keys() { return readdirSync(this.dir); }
}

const ROLE_SQL = `
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'nazar_app') then create role nazar_app; end if;
end $$;
grant usage on schema public to nazar_app;
grant select, insert, update, delete on all tables in schema public to nazar_app;
revoke update, delete on audit_log from nazar_app;
grant execute on function lookup_project_key(text), lookup_api_token(text), list_enabled_uptime_monitors(), purge_expired_events() to nazar_app;
`;

export async function createLocalStores(dir: string, schemaSql: string) {
  mkdirSync(dir, { recursive: true });
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(join(dir, 'pg'));
  await db.exec(schemaSql);
  await db.exec(ROLE_SQL);
  const state = new PgStateStore(pgliteSql(db, 'nazar_app'));

  const file = join(dir, 'events.jsonl');
  const rows: EventRow[] = existsSync(file)
    ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as EventRow)
    : [];
  const events = new MemoryEvents({ rows, onAppend: (r) => appendFileSync(file, r.map((x) => JSON.stringify(x)).join('\n') + '\n') });
  const blobs = new FsBlobs(join(dir, 'blobs'));
  return { db, state, events, blobs };
}
