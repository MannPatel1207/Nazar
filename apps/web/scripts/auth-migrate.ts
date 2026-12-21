// npm run auth:migrate — creates/updates Better Auth's tables (user, session, account, verification,
// organization, member, invitation) in the database at AUTH_DATABASE_URL or DATABASE_URL.
// Run it with the database OWNER role, then re-run the grants at the end of db/schema.sql so the
// nazar_app role can use the new tables. Local mode migrates automatically on startup.
const { getAuth, migrateAuth } = await import('../src/lib/server/auth.ts');
const { isLocalMode } = await import('../src/lib/server/env.ts');
const auth = await getAuth();
if (!isLocalMode()) await migrateAuth(auth);
console.log(isLocalMode() ? 'Local mode: auth tables are migrated automatically (done).' : 'Better Auth tables are up to date.');
process.exit(0);
export {};
