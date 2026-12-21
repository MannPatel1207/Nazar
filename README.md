# Nazar (codename)

Error and app monitoring for mobile and web: crashes, performance, replay, uptime and logs, with an MCP server and a traceable AI assistant. India-first, launching on free serverless tiers.

Plans (claude.ai artifacts, private to the owner until shared):

- Business plan: https://claude.ai/artifact/6GgWEPzKWJTAiPq332jx2L
- Implementation plan: https://claude.ai/artifact/A23gewrh4em7hfCm5v5Jir
- Dashboard designs: https://claude.ai/artifact/GoKNqj57yRnBTgi8FjkvZy

Current phase: **Phase 0 (foundation)**. See [docs/phase-0.md](docs/phase-0.md).

## Layout

| Path | What |
|---|---|
| `adr/` | Architecture decision records |
| `protocol/v1/` | Wire protocol: envelope JSON schema and golden test vectors every SDK and the ingest service must pass |
| `packages/shared/` | Code shared by ingest and jobs: envelope validation, PII scrubbing, fingerprinting |
| `services/ingest-worker/` | Ingest endpoint for Cloudflare Workers (free tier) |
| `security/` | Threat model, hostile-payload corpus |
| `docs/` | Phase trackers, runbooks |

Planned, not yet created: `sdk/` (Rust core + platform layers), `services/jobs/`, `services/mcp-server/`, `services/ai-gateway/`, `apps/web/`.

## Run the tests

Requires Node 22.6 or later. No dependencies to install.

```sh
npm test
```
