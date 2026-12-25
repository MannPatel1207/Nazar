// npm run db:migrate — runs on every Vercel build (see vercel.json), before `next build`.
// Idempotent: applies db/schema.sql, creates/updates the restricted nazar_app role, creates or
// updates Better Auth's tables, then grants nazar_app access. Uses the OWNER connection
// (DATABASE_URL_UNPOOLED or DATABASE_URL, as Neon's Vercel integration provides them).
// The running app connects as nazar_app (env.ts appDatabaseUrl), so row-level security applies.
// Skipped when DATABASE_URL is unset (local mode migrates itself).

const ownerUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!ownerUrl) {
  console.log('[db:migrate] DATABASE_URL not set: local mode, nothing to do.');
  process.exit(0);
}
const pw = process.env.NAZAR_APP_DB_PASSWORD ?? '';
if (!/^[A-Za-z0-9_-]{24,128}$/.test(pw)) {
  console.error('[db:migrate] NAZAR_APP_DB_PASSWORD must be 24–128 characters of A–Z a–z 0–9 _ -');
  process.exit(1);
}

const { Pool, neonConfig } = await import('@neondatabase/serverless');
neonConfig.webSocketConstructor ??= globalThis.WebSocket;
const { appDbRole, schemaSql } = await import('../src/lib/server/env.ts');
const role = appDbRole(); // validated identifier, safe to inline
const pool = new Pool({ connectionString: ownerUrl });
const host = new URL(ownerUrl).host;

try {
  console.log(`[db:migrate] applying schema on ${host}/${new URL(ownerUrl).pathname.slice(1)} (app role ${role})`);
  await pool.query(schemaSql());

  // Role name and password are validated above, so inlining them is safe (CREATE/ALTER ROLE take
  // no parameters). Only this environment's role may connect to this database.
  await pool.query(`
    do $$ begin
      if not exists (select from pg_roles where rolname = '${role}') then create role ${role} login; end if;
      execute format('revoke connect on database %I from public', current_database());
      execute format('grant connect on database %I to ${role}', current_database());
    end $$;
    alter role ${role} with login nobypassrls password '${pw}';`);

  // Better Auth's tables, created as the owner.
  process.env.AUTH_DATABASE_URL = ownerUrl;
  const { getAuth, migrateAuth } = await import('../src/lib/server/auth.ts');
  await migrateAuth(await getAuth());

  await pool.query(`
    grant usage on schema public to ${role};
    grant select, insert, update, delete on all tables in schema public to ${role};
    revoke update, delete on audit_log from ${role};
    grant execute on function lookup_project_key(text), lookup_api_token(text), list_enabled_uptime_monitors(), purge_expired_events() to ${role};`);
  console.log('[db:migrate] done');
} catch (e) {
  console.error('[db:migrate] failed:', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
process.exit(process.exitCode ?? 0);
export {};
