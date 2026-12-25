import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PgStateStore, pgliteSql } from '../src/index.ts';

// A fresh in-process Postgres with the real schema. Queries run as nazar_app (not the owner),
// so row-level security applies exactly as in production.
export async function freshStore() {
  const db = new PGlite();
  await db.exec(readFileSync(new URL('../../../db/schema.sql', import.meta.url), 'utf8'));
  await db.exec(`
    create role nazar_app;
    grant usage on schema public to nazar_app;
    grant select, insert, update, delete on all tables in schema public to nazar_app;
    revoke update, delete on audit_log from nazar_app;
    grant execute on function lookup_project_key(text), lookup_api_token(text), list_enabled_uptime_monitors(), purge_expired_events() to nazar_app;
  `);
  return { db, store: new PgStateStore(pgliteSql(db, 'nazar_app')) };
}
