# 0001 · One monorepo

- Status: accepted · 2026-12-20

## Context
The wire protocol, SDKs, ingest service and dashboard must change together. A protocol change that reaches the SDKs but not ingest (or the reverse) loses customer data.

## Decision
One repository. `protocol/` is the source of truth; every SDK and the ingest service run the golden vectors in `protocol/v1/vectors/` in CI. Any change under `protocol/` needs an ADR and a version bump.

## Consequences
- One CI pipeline with one set of security gates.
- The open-source parts (SDK platform layers, protocol spec; see ADR 0003) are mirrored to public repositories from here.
