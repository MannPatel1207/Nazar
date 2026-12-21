// Nazar MCP server: Streamable HTTP, read-only tools, bearer API tokens.
// `handle(req, deps)` is pure (no env, no globals except the in-isolate limiters) so tests drive it
// directly; src/worker.ts builds the deps from the Worker environment.
//
// Request pipeline for POST /mcp:
//   Origin allowlist -> method/content-type/accept -> Content-Length cap -> bearer token
//   -> body (64 KB cap) -> JSON-RPC parse -> per-token rate limit -> era dispatch:
//      * `initialize`, or no per-request _meta     -> legacy (2025-11-25 / 06-18 / 03-26)
//      * `_meta` protocolVersion / modern header    -> modern (2026-07-28), with header checks
//
// TODO(OAuth phase, threat model T12): today the only credential is a long-lived `nz_tok_` API
// token. The protected-resource metadata below lists no authorization server, so OAuth-only
// clients cannot sign in yet. Next: an OAuth 2.1 authorization server (PKCE, Client ID Metadata
// Documents, RFC 8707 resource binding, 1-hour access tokens with rotating refresh tokens,
// per-user consent + revocation page), add it to `authorization_servers`, and validate the
// token audience here. Write tools wait for that phase (ADR 0004).

import type { EventQuery, Scope, StateStore, TokenAuth } from '../../../packages/stores/src/index.ts';
import { sha256Hex } from '../../../packages/stores/src/index.ts';
import {
  DEFAULT_LEGACY, ERR, INSTRUCTIONS, LATEST_LEGACY, LEGACY_VERSIONS, META, MODERN_VERSIONS, SERVER_INFO,
  checkMessage, decodeHeaderValue, isObject, rpcError, rpcResult
} from './protocol.ts';
import type { Id, Out, RpcMessage } from './protocol.ts';
import { TokenBucket, TouchThrottle } from './limits.ts';
import { TOOLS, TOOL_BY_NAME, READ_SCOPES, ToolError, allowed, describe, effectiveScopes, summarizeArgs } from './tools.ts';
import { validate } from './schema.ts';
import { fenceResult } from './fence.ts';

export interface Deps {
  state: StateStore;
  events: EventQuery;
  resourceUrl: string;              // canonical MCP endpoint, e.g. https://mcp.nazar.dev/mcp
  allowedOrigins?: string[];        // browser Origins allowed to call (exact match); empty = none
  authorizationServers?: string[];  // OAuth AS issuers; empty until the OAuth phase
  documentationUrl?: string;
  limiter?: TokenBucket;
  touch?: TouchThrottle;
  now?: () => number;
  defer?: (p: Promise<unknown>) => void;   // ctx.waitUntil in the Worker
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

export const MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH = 10;
const TOKEN_RE = /^nz_tok_[A-Za-z0-9_-]{16,128}$/;

// Shared by every request in this isolate (see limits.ts for why that is acceptable).
const ISOLATE_LIMITER = new TokenBucket({ capacity: 60, perMinute: 60 });
const ISOLATE_TOUCH = new TouchThrottle();

const BASE_HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

interface Ctx {
  deps: Deps;
  auth: TokenAuth;
  scopes: Set<Scope>;
  limiter: TokenBucket;
  metadataUrl: string;
  now: number;
  log: (msg: string, data?: Record<string, unknown>) => void;
}

// ---------------------------------------------------------------------------------------------

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const log = deps.log ?? (() => {});
  const url = new URL(req.url);
  const resource = new URL(deps.resourceUrl);
  const mcpPath = resource.pathname.replace(/\/$/, '') || '/';
  const metadataPath = '/.well-known/oauth-protected-resource' + (mcpPath === '/' ? '' : mcpPath);
  const metadataUrl = resource.origin + metadataPath;
  const origin = req.headers.get('origin');
  const originOk = !origin || (deps.allowedOrigins ?? []).includes(origin);
  const cors: Record<string, string> = origin && originOk ? { 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-expose-headers': 'WWW-Authenticate' } : {};

  // RFC 9728 metadata: the path-inserted form plus the bare form, both public.
  if (url.pathname === metadataPath || url.pathname === '/.well-known/oauth-protected-resource') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
    const meta: Record<string, unknown> = {
      resource: resource.origin + (mcpPath === '/' ? '' : mcpPath),
      scopes_supported: READ_SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'Nazar MCP (read-only)'
    };
    if (deps.documentationUrl) meta.resource_documentation = deps.documentationUrl;
    if (deps.authorizationServers?.length) meta.authorization_servers = deps.authorizationServers;
    return Response.json(meta, { headers: { 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*' } });
  }

  if (url.pathname !== mcpPath) return new Response('not found', { status: 404, headers: BASE_HEADERS });

  // DNS-rebinding / browser defence: any Origin not on the allowlist is refused outright.
  if (!originOk) return json(403, rpcError(null, ERR.INVALID_REQUEST, 'Origin not allowed'));

  if (req.method === 'OPTIONS' && origin) {
    return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-method, mcp-name', 'access-control-max-age': '600' } });
  }
  // No standalone SSE stream (removed in 2026-07-28, optional before) and no sessions to delete.
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { ...BASE_HEADERS, ...cors, allow: 'POST' } });

  const ct = (req.headers.get('content-type') ?? '').toLowerCase();
  if (!ct.startsWith('application/json')) return json(415, rpcError(null, ERR.INVALID_REQUEST, 'Content-Type must be application/json'), cors);
  const accept = (req.headers.get('accept') ?? '').toLowerCase();
  if (accept && !/(application\/json|application\/\*|\*\/\*)/.test(accept)) return json(406, rpcError(null, ERR.INVALID_REQUEST, 'Accept must allow application/json'), cors);

  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) return json(413, rpcError(null, ERR.INVALID_REQUEST, `Body larger than ${MAX_BODY_BYTES} bytes`), cors);

  // ---- Authentication (before reading the body, so anonymous traffic costs almost nothing) ----
  const challenge = (extra = '') => `Bearer resource_metadata="${metadataUrl}", scope="${READ_SCOPES.join(' ')}"${extra}`;
  const m = /^Bearer[ ]+(\S+)\s*$/i.exec(req.headers.get('authorization') ?? '');
  if (!m) return json(401, rpcError(null, ERR.INVALID_REQUEST, 'Missing bearer token'), { ...cors, 'www-authenticate': challenge() });
  let auth: TokenAuth | null = null;
  if (TOKEN_RE.test(m[1])) {
    try { auth = await deps.state.lookupToken(await sha256Hex(m[1])); }
    catch (e) { log('token lookup failed', { error: String(e) }); return json(503, rpcError(null, ERR.INTERNAL, 'Temporarily unavailable'), { ...cors, 'retry-after': '5' }); }
  }
  if (!auth) return json(401, rpcError(null, ERR.INVALID_REQUEST, 'Invalid, expired or revoked token'), { ...cors, 'www-authenticate': challenge(', error="invalid_token"') });

  const now = (deps.now ?? Date.now)();
  const touch = deps.touch ?? ISOLATE_TOUCH;
  if (touch.due(auth.tokenId)) {
    const p = deps.state.touchApiToken(auth.orgId, auth.tokenId).catch((e) => log('touch failed', { error: String(e) }));
    if (deps.defer) deps.defer(p); else await p;
  }

  // ---- Body ----
  const raw = await readBody(req, MAX_BODY_BYTES);
  if (raw === null) return json(413, rpcError(null, ERR.INVALID_REQUEST, `Body larger than ${MAX_BODY_BYTES} bytes`), cors);
  let msg: unknown;
  try { msg = JSON.parse(raw); } catch { return json(400, rpcError(null, ERR.PARSE, 'Parse error'), cors); }

  const ctx: Ctx = { deps, auth, scopes: effectiveScopes(auth.scopes), limiter: deps.limiter ?? ISOLATE_LIMITER, metadataUrl, now, log };
  const hdrVersion = req.headers.get('mcp-protocol-version');

  let out: Out;
  if (Array.isArray(msg)) out = await batch(msg, hdrVersion, ctx);
  else out = await single(msg, req.headers, ctx);
  const headers = { ...cors, ...(out.headers ?? {}) };
  if (out.body === undefined) return new Response(null, { status: out.status, headers: { ...BASE_HEADERS, ...headers } });
  return json(out.status, out.body, headers);
}

// ---------------------------------------------------------------------------------------------

async function single(msg: unknown, h: Headers, ctx: Ctx): Promise<Out> {
  const bad = checkMessage(msg);
  if (bad) return { status: 400, body: rpcError(isObject(msg) ? (msg.id as Id) : null, ERR.INVALID_REQUEST, `Invalid request: ${bad}`) };
  const m = msg as RpcMessage;

  const wait = ctx.limiter.take(ctx.auth.tokenId);
  if (wait) return rateLimited(m.id ?? null, wait);

  const hdrVersion = h.get('mcp-protocol-version');
  const meta = isObject(m.params?._meta) ? (m.params!._meta as Record<string, unknown>) : undefined;
  const metaVersion = meta?.[META.version];
  // Per-request _meta (or a modern version header) selects the stateless 2026-07-28 semantics; an
  // `initialize`, or a request with neither, is a legacy client. A legacy request carrying an
  // unknown version header gets the legacy "unsupported version" 400.
  const modern = m.method !== 'initialize' && (metaVersion !== undefined || (hdrVersion !== null && (MODERN_VERSIONS as readonly string[]).includes(hdrVersion)));
  return modern ? modernDispatch(m, h, meta, ctx) : legacyDispatch(m, hdrVersion ?? DEFAULT_LEGACY, ctx);
}

async function batch(items: unknown[], hdrVersion: string | null, ctx: Ctx): Promise<Out> {
  // Only 2025-03-26 had JSON-RPC batching; it was removed in 2025-06-18.
  if ((hdrVersion ?? DEFAULT_LEGACY) !== '2025-03-26') return { status: 400, body: rpcError(null, ERR.INVALID_REQUEST, 'Batch requests are not supported in this protocol version') };
  if (items.length === 0 || items.length > MAX_BATCH) return { status: 400, body: rpcError(null, ERR.INVALID_REQUEST, `A batch must hold 1 to ${MAX_BATCH} messages`) };
  const results: unknown[] = [];
  for (const it of items) {
    const bad = checkMessage(it);
    if (bad) { results.push(rpcError(isObject(it) ? (it.id as Id) : null, ERR.INVALID_REQUEST, `Invalid request: ${bad}`)); continue; }
    const m = it as RpcMessage;
    if (m.method === 'initialize') { if (m.id !== undefined) results.push(rpcError(m.id, ERR.INVALID_REQUEST, 'initialize must not be batched')); continue; }
    const wait = ctx.limiter.take(ctx.auth.tokenId);
    if (wait) { if (m.id !== undefined) results.push(rateLimited(m.id, wait).body); continue; }
    const out = await legacyDispatch(m, '2025-03-26', ctx);
    if (out.body !== undefined) results.push(out.body);
  }
  return results.length ? { status: 200, body: results } : { status: 202 };
}

function rateLimited(id: Id | null, wait: number): Out {
  return { status: 429, headers: { 'retry-after': String(wait) }, body: rpcError(id, ERR.RATE_LIMITED, `Rate limit exceeded; retry in ${wait} s`, { retryAfterSeconds: wait }) };
}

// ---- Legacy era: initialize handshake, no sessions minted -----------------------------------

async function legacyDispatch(m: RpcMessage, version: string, ctx: Ctx): Promise<Out> {
  if (!(LEGACY_VERSIONS as readonly string[]).includes(version)) {
    return { status: 400, body: rpcError(m.id ?? null, ERR.INVALID_REQUEST, `Unsupported protocol version ${String(version).slice(0, 32)}`, { supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS] }) };
  }
  // Notifications (notifications/initialized, cancelled, ...) and stray responses: accept, no body.
  if (m.id === undefined) return { status: 202 };
  const id = m.id as Id;
  const p = m.params ?? {};
  switch (m.method) {
    case 'initialize': {
      const asked = typeof p.protocolVersion === 'string' ? p.protocolVersion : '';
      const chosen = (LEGACY_VERSIONS as readonly string[]).includes(asked) ? asked : LATEST_LEGACY;
      return ok(id, { protocolVersion: chosen, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return listTools(id, p, ctx, false);
    case 'tools/call':
      return callTool(id, p, ctx, version === '2025-03-26' ? 'v0326' : 'legacy');
    default:
      return { status: 200, body: rpcError(id, ERR.METHOD_NOT_FOUND, `Method not found: ${String(m.method).slice(0, 64)}`) };
  }
}

// ---- Modern era (2026-07-28): stateless, everything per request -----------------------------

async function modernDispatch(m: RpcMessage, h: Headers, meta: Record<string, unknown> | undefined, ctx: Ctx): Promise<Out> {
  const id = m.id ?? null;
  const hdrVersion = h.get('mcp-protocol-version');
  const metaVersion = meta?.[META.version];
  const mismatch = (msg: string): Out => ({ status: 400, body: rpcError(id, ERR.HEADER_MISMATCH, `Header mismatch: ${msg}`) });

  if (typeof metaVersion !== 'string') return { status: 400, body: rpcError(id, ERR.INVALID_PARAMS, `Missing _meta["${META.version}"]`) };
  if (hdrVersion === null) return mismatch('MCP-Protocol-Version header is required');
  if (hdrVersion !== metaVersion) return mismatch(`MCP-Protocol-Version header '${hdrVersion.slice(0, 32)}' does not match body '${metaVersion.slice(0, 32)}'`);
  if (!(MODERN_VERSIONS as readonly string[]).includes(metaVersion)) {
    return { status: 400, body: rpcError(id, ERR.UNSUPPORTED_VERSION, 'Unsupported protocol version', { supported: [...MODERN_VERSIONS], requested: metaVersion.slice(0, 32) }) };
  }
  if (!isObject(meta![META.clientCaps])) return { status: 400, body: rpcError(id, ERR.INVALID_PARAMS, `Missing _meta["${META.clientCaps}"]`) };

  // Notifications: none are defined for clients on Streamable HTTP in this revision; accept and drop.
  if (m.id === undefined) return { status: 202 };

  const mcpMethod = h.get('mcp-method');
  if (mcpMethod === null) return mismatch('Mcp-Method header is required');
  if (mcpMethod !== m.method) return mismatch(`Mcp-Method header '${mcpMethod.slice(0, 64)}' does not match body method`);

  const p = m.params ?? {};
  switch (m.method) {
    case 'server/discover':
      return ok(m.id as Id, {
        resultType: 'complete', supportedVersions: [...MODERN_VERSIONS], capabilities: { tools: { listChanged: false } },
        instructions: INSTRUCTIONS, ttlMs: 3_600_000, cacheScope: 'public', _meta: { [META.serverInfo]: SERVER_INFO }
      });
    case 'tools/list':
      return listTools(m.id as Id, p, ctx, true);
    case 'tools/call': {
      const nameHdr = h.get('mcp-name');
      if (nameHdr === null) return mismatch('Mcp-Name header is required for tools/call');
      if (decodeHeaderValue(nameHdr) !== p.name) return mismatch('Mcp-Name header does not match params.name');
      return callTool(m.id as Id, p, ctx, 'modern');
    }
    default:
      // ping, initialize-era methods and anything unknown. 404 + a JSON-RPC body marks us as modern.
      return { status: 404, body: rpcError(m.id as Id, ERR.METHOD_NOT_FOUND, `Method not found: ${String(m.method).slice(0, 64)}`) };
  }
}

// ---- Shared method implementations -----------------------------------------------------------

const ok = (id: Id, result: unknown): Out => ({ status: 200, body: rpcResult(id, result) });

function listTools(id: Id, p: Record<string, unknown>, ctx: Ctx, modern: boolean): Out {
  // All tools fit on one page, so no cursor is ever issued and any cursor is invalid.
  if (p.cursor !== undefined) return { status: 200, body: rpcError(id, ERR.INVALID_PARAMS, 'Invalid cursor') };
  // Deterministic order; only tools this token's scopes allow (the list varies by credential).
  const tools = TOOLS.filter((t) => allowed(t, ctx.scopes)).map(describe);
  return ok(id, modern
    ? { resultType: 'complete', tools, ttlMs: 300_000, cacheScope: 'private', _meta: { [META.serverInfo]: SERVER_INFO } }
    : { tools });
}

type Era = 'modern' | 'legacy' | 'v0326';

async function callTool(id: Id, p: Record<string, unknown>, ctx: Ctx, era: Era): Promise<Out> {
  const { auth, deps } = ctx;
  if (typeof p.name !== 'string' || p.name.length === 0 || p.name.length > 128) return { status: era === 'modern' ? 400 : 200, body: rpcError(id, ERR.INVALID_PARAMS, 'params.name must be a tool name') };
  if (p.arguments !== undefined && !isObject(p.arguments)) return { status: era === 'modern' ? 400 : 200, body: rpcError(id, ERR.INVALID_PARAMS, 'params.arguments must be an object') };
  const args = (p.arguments ?? {}) as Record<string, unknown>;
  const name = p.name;
  const tool = TOOL_BY_NAME.get(name);
  const started = Date.now();
  const audit = (outcome: string) => deps.state.audit(auth.orgId, auth.userId, 'mcp.tool', name.slice(0, 64), {
    args: summarizeArgs(args), outcome, tokenId: auth.tokenId, ms: Date.now() - started
  });

  // Every call is audited before anything is returned; if the audit write fails, no data leaves.
  const finish = async (outcome: string, out: Out): Promise<Out> => {
    try { await audit(outcome); }
    catch (e) { ctx.log('audit failed', { error: String(e), tool: name }); return { status: 200, body: rpcError(id, ERR.INTERNAL, 'Internal error') }; }
    ctx.log('tool call', { tool: name.slice(0, 64), outcome, ms: Date.now() - started, org: auth.orgId });
    return out;
  };

  if (!tool) return finish('unknown_tool', { status: 200, body: rpcError(id, ERR.INVALID_PARAMS, `Unknown tool: ${name.slice(0, 64)}`) });

  if (!allowed(tool, ctx.scopes)) {
    const need = tool.anyScope.join(' ');
    return finish('forbidden', {
      status: 403,
      headers: { 'www-authenticate': `Bearer error="insufficient_scope", scope="${need}", resource_metadata="${ctx.metadataUrl}", error_description="This token lacks the scope for ${tool.name}"` },
      body: rpcError(id, ERR.FORBIDDEN, `Insufficient scope: ${tool.name} needs ${tool.anyScope.join(' or ')}`, { requiredScopes: tool.anyScope })
    });
  }

  const errors = validate(tool.inputSchema, args);
  if (errors.length) return finish('invalid_args', ok(id, toolError(`Invalid arguments for ${tool.name}: ${errors.slice(0, 10).join('; ')}`, era)));

  try {
    const data = await tool.run(args, { orgId: auth.orgId, userId: auth.userId, state: deps.state, events: deps.events, now: ctx.now });
    const { text, structured } = fenceResult(data);
    const result: Record<string, unknown> = { content: [{ type: 'text', text }], isError: false };
    if (era !== 'v0326') result.structuredContent = structured;   // structuredContent arrived in 2025-06-18
    if (era === 'modern') { result.resultType = 'complete'; result._meta = { [META.serverInfo]: SERVER_INFO }; }
    return finish('ok', ok(id, result));
  } catch (e) {
    if (e instanceof ToolError) return finish(e.outcome, ok(id, toolError(e.message, era)));
    ctx.log('tool failed', { tool: tool.name, error: String(e) });
    return finish('error', ok(id, toolError('The data store did not answer. Try again in a moment.', era)));
  }
}

function toolError(message: string, era: Era) {
  const r: Record<string, unknown> = { content: [{ type: 'text', text: message }], isError: true };
  if (era === 'modern') r.resultType = 'complete';
  return r;
}

// ---- HTTP helpers ----------------------------------------------------------------------------

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...BASE_HEADERS, ...headers } });
}

// Reads at most `max` bytes; returns null when the body is larger (Content-Length can be absent
// or wrong with chunked uploads, so the stream is counted).
async function readBody(req: Request, max: number): Promise<string | null> {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(buf);
}
