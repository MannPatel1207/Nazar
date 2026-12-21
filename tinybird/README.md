# Tinybird (free plan)

Data sources and endpoints for event storage (ADR 0002).

```sh
npm i -g @tinybirdco/tinybird-cli   # or: pip install tinybird-cli
tb login
tb deploy                            # from this folder
```

Tokens:

- **Ingest Worker:** an append-only token for `events_v1` (`DATASOURCES:APPEND:events_v1`). Secret `TINYBIRD_TOKEN` in the ingest Worker.
- **Query layer (dashboard, MCP, jobs):** never uses a raw read token. `packages/stores` signs a short-lived JWT with the workspace admin token, with `fixed_params: { org_id }` on every endpoint. A tenant's query can only ever see its own org, even if a bug passes the wrong `org_id`.

Every endpoint requires `org_id`.
