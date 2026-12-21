# 0005 · Wire protocol v1

- Status: accepted (draft until P1 exit) · 2026-12-20

## Decision
- `POST /api/{projectId}/events`, JSON body, optional `Content-Encoding: gzip`.
- Header `X-Key: <public ingest key>`. The key is public by design: it can only write events to one project, limited by origin/bundle allowlists and quotas.
- Body: `{ v: 1, sdk, sentAt, items[] }`, at most 100 items, at most 64 KB compressed (free-tier CPU budget) and 1 MB decompressed.
- Invalid items are dropped individually and reported; one bad item never drops the batch.
- Responses: `202 {accepted, dropped[]}`, `400`, `401`, `403`, `413`, `415`, `429` with `Retry-After`, `503` with `Retry-After`.
- Schema: `protocol/v1/envelope.schema.json`. Golden vectors: `protocol/v1/vectors/`.

## Consequences
Breaking changes need `v: 2` and a period where ingest accepts both.
