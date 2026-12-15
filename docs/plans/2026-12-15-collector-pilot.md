# Read-only Collector Pilot Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make a single-floor, read-only telemetry pilot trustworthy by preserving the server's accepted-reception time through cached browser snapshots and applying an explicitly configured freshness policy.

**Architecture:** Keep the existing collector, ordering rules, SQLite event/order transactions and REST/WebSocket wire protocols. Add reception metadata only to the authenticated collector snapshot; an opt-in collector adapter passes validated reception metadata separately from business state. Keep explicit per-asset store freshness overrides separate from source-owned policies so switching back to mock cannot inherit a collector timeout. Existing upstream-disconnection HTTP 503 behavior remains intact.

**Tech Stack:** Node.js SQLite, TypeScript, Vite, native DOM/Three.js and Playwright.

---

## Scope and boundaries

- Pilot boundary: one building/floor and a small representative device list; actual building, gateway, identifiers, reporting period and operators must be supplied by the site.
- Use `mode: collector`, not direct browser device control. Never create gateway credentials or change deployment configuration on the user's behalf.
- Add optional `TWIN_TELEMETRY_STALE_MS` (safe integer 1–2147483647). No implicit timeout for existing installations.
- A cached state keeps the server's accepted reception time. Duplicate/late sequence numbers do not refresh it. An expired sample does not become a business `offline` state and cannot recover an incident.
- Preserve the existing no-WebGL workflow, source-health error path, event/order lifecycle, inspection and shift workflows, schema/backup compatibility, and the uncommitted engine/search optimizations.
- No new dashboard, fake metrics, production device controls, framework or dependency.

## Task 1: Establish failing regression evidence

**Create:** `tests/collector-pilot.spec.ts`.

1. Use an in-memory telemetry database and deterministic clock to assert that `modelSnapshot(source, staleAfterMs)` includes per-model `freshness[id].receivedAtMs` from `seenMs`; duplicate and late packets must not advance it. Check no default timeout.
2. Assert that collector startup rejects malformed `TWIN_TELEMETRY_STALE_MS` before starting any network work, and exposes a valid configured timeout in its status.
3. Run a real local HTTP gateway, private Vite server and isolated database. Log in, opt into collector mode through a page route, and exercise browser state/freshness, upstream failure, reconnection and read-only commands. Use actual collector API responses; never replace the store with a fake.
4. Add malformed collector-metadata coverage: reject missing/invalid receive times as an envelope rather than silently substituting browser time or partially applying peers.
5. Run `PATH=/usr/local/bin:$PATH TWIN_BACKUP_ENABLED=false TWIN_SOFTWARE_RENDERER=1 npm test -- tests/collector-pilot.spec.ts`; confirm failures demonstrate missing metadata/policy, not setup errors.

## Task 2: Preserve authoritative reception metadata

**Modify:** `server/telemetry.mjs`, `server/telemetry-collector.mjs`, `server/orders.mjs`.

1. Validate the optional timeout using the same bounded timer range as polling. Include it in collector status only when explicitly set.
2. Select `seenMs` in the existing model snapshot query and return `freshness: { [modelId]: { receivedAtMs: seenMs } }`, plus optional `staleAfterMs`.
3. Pass the configured timeout from the authenticated snapshot route. Keep its upstream-disconnection check and read-only method guard.
4. Do not alter database schema, ordering, accepted timestamps, event recovery or backup format.

**Modify:** `src/data/types.ts`, `src/data/validation.ts`, `src/data/store.ts`, `src/data/remoteSource.ts`, `src/data/configuredSource.ts`.

5. Add `AssetReception` with required `receivedAtMs` and optional `staleAfterMs`; permit source callbacks to attach it as a separate optional argument. Do not add reception fields to the external TwinEvent parser.
6. Validate collector metadata atomically before delivering any state: a nonnegative safe-integer receive timestamp within Date range for every validated state, and a positive bounded timeout when present.
7. Opt the existing collector adapter into this format; direct REST/WS sources retain their current behavior.
8. Let the store construct freshness from validated source reception instead of browser polling time. Preserve existing per-asset `setStaleAfter` overrides; discard source-owned expiry on source replacement. Schedule the existing stale timer against the original timestamp.
9. Run the pilot tests until green; build with `npm run build`.

## Task 3: Operational handoff and regression checks

**Create:** `docs/operations/single-floor-pilot.md`; **Modify:** `README.md`.

1. Record owner/scope inputs, read-only configuration, four-column device manifest, explicit expiry choice, account roles, and stop/rollback procedures.
2. Provide acceptance checks for first reception, duplicate/late packets, expired data, upstream outage, reconnect, incident/order recovery, shift signing and backup restoration. Separate automated local-gateway evidence from physical-site checks.
3. Explain that freshness expiry is not an offline event, signed acceptance is historical evidence, and outage-time transient events require upstream replay.
4. Run pilot, operations, duty-workspace, floor-status-layer, workspace-source-status, workspace-state-refresh and engine-visibility tests. Run `npm run build`, `git diff --check HEAD`, and inspect the final worktree status.
5. Report actual results and the external blocker: no real gateway/site manifest supplied. Do not claim a physical pilot was completed; leave changes reviewable without committing or pushing.
