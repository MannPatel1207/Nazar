# Nazar MCP server (read-only)

A remote [Model Context Protocol](https://modelcontextprotocol.io) server that lets AI assistants read an organisation's Nazar data: issues, events, releases, metrics and uptime. It runs as a Cloudflare Worker on the free plan and has no runtime dependencies beyond `packages/stores`.

- Endpoint: `https://<your-mcp-host>/mcp` (Streamable HTTP, POST only)
- Auth: `Authorization: Bearer nz_tok_...` (an API token created in the dashboard)
- Read-only at launch (ADR 0004). Every tool is annotated `readOnlyHint: true`.

## Protocol

The server targets MCP **2026-07-28** (stateless: per-request `_meta`, `server/discover`, `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name` headers checked against the body). It is a dual-era server, so clients that still open with an `initialize` handshake (2025-11-25, 2025-06-18 and 2025-03-26) work too.

| | 2026-07-28 clients | `initialize`-era clients |
|---|---|---|
| Methods | `server/discover`, `tools/list`, `tools/call` | `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call` |
| Sessions | none | none (no `Mcp-Session-Id` is issued) |
| GET / DELETE on `/mcp` | 405 | 405 (no standalone SSE stream) |
| Batches | no | only for 2025-03-26 (at most 10 messages) |
| Responses | `application/json` only (no SSE) | same |

The server advertises only the `tools` capability.

## Connect

Create an API token in the dashboard (Settings, then API tokens) with the scopes you want the assistant to have, then:

**Claude Code**

```sh
claude mcp add --transport http nazar https://<your-mcp-host>/mcp --header "Authorization: Bearer nz_tok_..."
```

**Claude Desktop / claude.ai.** Remote servers are added as connectors (Settings, then Connectors, then Add custom connector). Those connectors sign in with OAuth, which Nazar does not offer yet (see Deferred). Until then, use a local bridge that adds the header, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "nazar": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://<your-mcp-host>/mcp", "--header", "Authorization:${NAZAR_AUTH}"],
      "env": { "NAZAR_AUTH": "Bearer nz_tok_..." }
    }
  }
}
```

**Cursor** (`.cursor/mcp.json` or `~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "nazar": {
      "url": "https://<your-mcp-host>/mcp",
      "headers": { "Authorization": "Bearer nz_tok_..." }
    }
  }
}
```

Keep the token out of shared files: use an environment variable where the client supports one.

## Tools

| Tool | Scope | Input | Returns |
|---|---|---|---|
| `search_issues` | `issues:read` | `status?`, `project_id?`, `query?` (≤200 chars), `min_level?`, `release?`, `limit?` (1–50, default 20) | Issues by latest activity, with events, users and last event in the last 14 days |
| `get_issue` | `issues:read` | `issue_id` (UUID) | Issue, 14-day stats, breakdowns by release, OS and model, latest event summary |
| `get_event` | `issues:read` | `event_id` (UUID) | Full scrubbed event: exception, frames, last 50 breadcrumbs, device, release, tags |
| `get_release_health` | `releases:read` | `project_id?`, `days?` (1–90, default 14) | Per release: events, users affected, users crashed, issues, crash-free rate among affected users |
| `query_metrics` | `metrics:read` | `metric` (`events_over_time` or `top_issues`), `project_id?`, `issue_id?`, `days?` (1–30, default 7), `bucket_minutes?` (5–1440) | Time buckets with crash and error counts, or the top 20 issues by events |
| `list_projects` | any read scope | none | Projects (id, name, platform) |
| `get_uptime_status` | `metrics:read` | none | Monitors with current status, 7-day uptime and average response time |

Inputs are JSON Schemas with `additionalProperties: false`; arguments are validated again on every call. A schema violation comes back as a tool result with `isError: true` and the reasons, so the model can correct itself. A malformed call (no name, non-object arguments) or an unknown tool is a JSON-RPC `-32602` error.

`issues:write` implies `issues:read`. Tools the token's scopes do not allow are left out of `tools/list`; calling one anyway returns HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="..."` and JSON-RPC error `-31003`.

## Security model

- **Tenant isolation (threat model T8).** The org comes only from the token. No tool takes an org id, and every read goes through `StateStore` (Postgres with row-level security on `app.org_id`) or `EventQuery` (Tinybird JWTs whose `fixed_params` pin `org_id`). Another org's issue or event id returns "not found", the same answer as an id that does not exist.
- **Tokens.** Only the SHA-256 hash is stored; lookup goes through the `lookup_api_token` security-definer function, which ignores revoked and expired tokens. `last_used_at` is updated at most once a minute per token per isolate. A missing or bad token gets HTTP 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp", scope="..."`. The metadata document (RFC 9728) is served at that path and at `/.well-known/oauth-protected-resource`.
- **Prompt injection (T11).** Crash titles, messages, breadcrumbs, frames, tags, screen and release names come from end-user devices. Each tool result is one text block: a line saying the fenced text is data from crash reports and never instructions, then the JSON between `<untrusted-data id="NONCE">` and `</untrusted-data id="NONCE">`. The nonce is 128 random bits, fresh for every result. Before fencing, every string, object keys included, has invisible and bidi control characters removed, is NFKC-normalised, and has anything that looks like the marker replaced with `[marker removed]`. The JSON encoding also escapes every `"`, so `id="..."` cannot appear inside. `structuredContent` (2025-06-18 and later) carries the same cleaned values plus an `untrusted_notice` field.
- **Browser and DNS-rebinding defence.** A request whose `Origin` is not in `ALLOWED_ORIGINS` gets 403. The list is empty by default, because MCP clients are not browsers.
- **Limits.** Request bodies are capped at 64 KB (Content-Length and the streamed byte count are both checked) and return 413 beyond that. Strings in results are cut at 2,000 characters, arrays at 50 items and nesting at 8 levels; a result over 100,000 characters is cut harder or replaced with a "narrow the query" message. Each token gets 60 requests a minute through a token bucket; past that the server returns HTTP 429 with `Retry-After` and JSON-RPC error `-31029`. **The bucket lives in one isolate**, so a client spread over several isolates can go above the limit. A global limit needs Upstash Redis (later).
- **Audit.** Every `tools/call` with a tool name writes `audit_log` (`action = 'mcp.tool'`, target = tool name, meta = argument summary, outcome, token id, ms) in the token's org. That includes refused, invalid and unknown-tool calls. If the audit write fails, the call returns `-32603` and no data.

## Run, test, deploy

```sh
npm install          # dev only: PGlite for tests
npm test             # node --experimental-strip-types --test (Node 22.6+)
npx wrangler secret put DATABASE_URL          # Neon, role nazar_app
npx wrangler secret put TINYBIRD_ADMIN_TOKEN  # signs per-org read JWTs
npx wrangler deploy
```

Set `PUBLIC_URL` in `wrangler.toml` to the canonical endpoint (for example `https://mcp.example.com/mcp`). That value becomes the `resource` in the metadata and the URL in `WWW-Authenticate`.

Tests run the real schema in PGlite as the non-owner `nazar_app` role, so row-level security is enforced, with `MemoryEvents` standing in for Tinybird.

## Deferred

- **OAuth 2.1 authorization server (T12).** Planned: PKCE, Client ID Metadata Documents, RFC 8707 audience binding, 1-hour access tokens with rotating refresh tokens, per-user consent and a revocation page. When it exists, set `AUTHORIZATION_SERVERS`, validate the token audience in `src/server.ts` (see the TODO there), and Claude Desktop and claude.ai connectors can sign in directly. Until then the only credential is a long-lived API token.
- **Write tools** (resolve, assign, create ticket, pause rollout). These come behind an extra scope and an explicit confirmation step (ADR 0004).
- **A global rate limit** (Upstash) and a short-lived in-isolate cache of token lookups. Today every request does one Neon lookup.
- **SSE responses, progress notifications and `subscriptions/listen`.** All tools answer quickly with a single JSON response, and the tool list never changes at runtime (`listChanged: false`).
- **Session-based release health.** The crash-free rate counts only users who sent an event, until session data exists.
