import type { Row, Sql, Stmt } from './pg-state.ts';

// Neon over HTTP: one non-interactive transaction per call; nothing stays connected, so it
// works in Cloudflare Workers and Vercel functions and lets the free database sleep.
// Pass the driver module when this package's own node_modules is not installed (e.g. on Vercel,
// where only apps/web is): neonSql(url, await import('@neondatabase/serverless')).
export async function neonSql(databaseUrl: string, driver?: { neon: typeof import('@neondatabase/serverless').neon }): Promise<Sql> {
  const { neon } = driver ?? await import('@neondatabase/serverless');
  const sql = neon(databaseUrl);
  return {
    async run(orgId: string | null, stmts: Stmt[]): Promise<Row[][]> {
      const queries = [];
      if (orgId) queries.push(sql.query(`select set_config('app.org_id', $1, true)`, [orgId]));
      for (const s of stmts) queries.push(sql.query(s.text, s.params ?? []));
      const results = (await sql.transaction(queries)) as unknown as Row[][];
      return orgId ? results.slice(1) : results;
    }
  };
}

// PGlite (Postgres compiled to WASM) for tests and local mode. `role` lets tests run as the
// non-owner app role so row-level security is really enforced.
export interface PgliteLike {
  transaction<T>(fn: (tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> }) => Promise<T>): Promise<T>;
}
export function pgliteSql(db: PgliteLike, role?: string): Sql {
  if (role && !/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error('bad role');
  return {
    run(orgId, stmts) {
      return db.transaction(async (tx) => {
        if (role) await tx.query(`set local role ${role}`);
        if (orgId) await tx.query(`select set_config('app.org_id', $1, true)`, [orgId]);
        const out: Row[][] = [];
        for (const s of stmts) out.push((await tx.query(s.text, s.params ?? [])).rows);
        return out;
      });
    }
  };
}
