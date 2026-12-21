// Cloudflare Worker (free plan) entry for the Nazar MCP server. Neon over HTTP for state (role
// nazar_app, row-level security), Tinybird for events with per-org JWTs signed from the admin
// token (fixed_params pin org_id server-side). Deps are built once per isolate and reused.

import { PgStateStore, TinybirdEvents, neonSql } from '../../../packages/stores/src/index.ts';
import { handle } from './server.ts';
import type { Deps } from './server.ts';

interface ExecutionContext { waitUntil(p: Promise<unknown>): void }

export interface Env {
  DATABASE_URL: string;            // Neon, role nazar_app (secret)
  TINYBIRD_URL: string;
  TINYBIRD_WORKSPACE_ID: string;
  TINYBIRD_ADMIN_TOKEN: string;    // signs short-lived per-org read JWTs (secret)
  PUBLIC_URL: string;              // canonical MCP endpoint, e.g. https://mcp.example.com/mcp
  ALLOWED_ORIGINS?: string;        // comma-separated browser Origins allowed to call; empty = none
  AUTHORIZATION_SERVERS?: string;  // comma-separated OAuth issuers; empty until the OAuth phase
  DOCS_URL?: string;
}

const log = (msg: string, data?: Record<string, unknown>) => console.log(JSON.stringify({ msg, ...data }));
const list = (s?: string) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

let base: Promise<Omit<Deps, 'defer'>> | null = null;

function build(env: Env): Promise<Omit<Deps, 'defer'>> {
  return (async () => ({
    state: new PgStateStore(await neonSql(env.DATABASE_URL)),
    events: new TinybirdEvents({ baseUrl: env.TINYBIRD_URL, workspaceId: env.TINYBIRD_WORKSPACE_ID, adminToken: env.TINYBIRD_ADMIN_TOKEN }),
    resourceUrl: env.PUBLIC_URL,
    allowedOrigins: list(env.ALLOWED_ORIGINS),
    authorizationServers: list(env.AUTHORIZATION_SERVERS),
    documentationUrl: env.DOCS_URL,
    log
  }))();
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!base) { base = build(env); base.catch(() => { base = null; }); }
    try {
      return await handle(req, { ...(await base), defer: (p) => ctx.waitUntil(p) });
    } catch (e) {
      log('unhandled', { error: String(e) });
      return Response.json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' } }, { status: 500 });
    }
  }
};
