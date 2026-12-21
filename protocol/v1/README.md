# Nazar wire protocol v1

- `envelope.schema.json`: the request body schema (JSON Schema 2020-12).
- `vectors/ingest.json`: requests and the exact responses the ingest service must give.
- `vectors/scrub.json`: PII scrubbing input/output pairs. SDKs scrub on the device and ingest scrubs again with the same rules.

Rules not expressible in the schema:

- Request: `POST /api/{projectId}/events`, `Content-Type: application/json`, optional `Content-Encoding: gzip`, header `X-Key`.
- Size limits: 64 KB gzip-compressed, 256 KB uncompressed body, 1 MB after decompression.
- `frames[0]` is the innermost frame (where the error was thrown).
- `ts` and `sentAt` must be parseable ISO-8601 date-times.
- Drop reasons are `missing:<field>`, `invalid:<field>`, `unknown:<field>` or `too_large:<field>`, reporting the first problem found in the item.

Changes need an ADR (see `adr/0005-protocol-v1.md`).
