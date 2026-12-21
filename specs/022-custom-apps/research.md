# Research: Custom Apps

Calls made in planning, each with what was rejected. Any can be reversed; reversing R1, R3 or R5 changes the plan's shape.

## R1. Splitting an app into a browser half and a gateway half

**Decision**: esbuild first strips TypeScript and JSX from the entry file; acorn parses the plain JavaScript to list the
named exports and the property names of the `server` object literal. Two virtual entry modules are generated:

- browser: re-exports `default`, `Panel`, `commands`, `meta`, `settings`, shared-data handles, and a `server` object whose
  non-internal members are stubs calling `POST /api/apps/<id>/call/<fn>`;
- gateway: re-exports `server`, `search`, `webhooks`, `background`, `settings`, shared-data handles, `skill`, `meta`.

esbuild bundles each with tree shaking. The browser build marks `node:*` and every `*.server.*` file as forbidden through a
resolve plugin that fails with the importer chain; the metafile proves no gateway-only input reached the output.

**Rationale**: esbuild is already a runtime dependency and bundles in milliseconds; it has no AST rewrite hook, so the
split needs a parser, and acorn is small, dependency-free and parses exactly the output esbuild produces.

**Alternatives**: the TypeScript compiler API at runtime (typescript 7 is a native binary; too heavy for every load, and it
stays optional, R4). Babel (large). A `"use server"` directive per function (operator chose one `server` object, Q3).
Separate files only (`server.ts` + `client.tsx`; the operator wanted one entry file, with extra files optional).

## R2. New runtime dependency: acorn

**Decision**: add `acorn` to `packages/hundredfold` dependencies.

**Rationale**: about 120 KB, no dependencies, ESTree output, maintained. Needed by R1 on every app build.

## R3. Where app gateway code runs

**Decision**: one `worker_threads` Worker per enabled app, started lazily (first call, search, webhook or timer) and eagerly
when the app has a background task. The main thread keeps the database and every side effect; the worker gets a `ctx`
proxy. A call past its limit terminates the worker; the call fails with a timeout and later calls start a new one. An
edit to the app replaces the worker after in-flight calls settle (bounded by the call limit).

**Rationale**: a loop that never yields cannot be interrupted on the main thread, and agents write apps; a runaway app must
not freeze every session (operator decision, borrowed from VS Code's extension host). Replacing the worker also frees old
code, which ESM re-import cannot (`docs/plugins.md:346`).

**Alternatives**: in-process like plugins (rejected: freezes the gateway). One shared worker for all apps (one app's loop
stalls the others). A child process per app (stronger isolation, heavier start and memory; worker threads are enough under
one-user full trust). `vm` contexts (same thread; no interruption of sync loops).

## R4. Type-checking and linting in `hundredfold app check`

**Decision**: `typescript` and `oxlint` become **optional** dependencies of `packages/hundredfold`, pinned to the repo's
versions. `check` writes a temporary `tsconfig.json` outside the app folder (strict, `jsx: react-jsx`, `paths` mapping
`@hundredfold/app` to the shipped `app-sdk/index.d.ts`) and runs the compiler with no emit; it runs oxlint with a shipped
JS plugin `hundredfold-app` holding the app rules (FR-041). If either is missing, `check` reports that part as skipped,
not passed.

**Rationale**: the operator wants TypeScript and lint feedback in the agent's loop; both are native and fast; optional keeps
an install working on a platform without their binaries.

**Alternatives**: download on demand with `npx` (needs the network at check time). Compile-only checks (misses the type
errors agents most often make). The repo's own oxlint config (not shipped; the app rules belong to the product).

## R5. Shared data

**Decision**: table `app_shared (app_id, key, kind, value_json, version)` plus a per-app version counter. Every write is an
op applied in one transaction: it validates the kind, applies the op to the stored value, bumps the app's version, and
broadcasts `{ key, op, ..., version }` to the app's socket subscribers and its worker. List items carry gateway-made
8-character ids. Size is checked on the stored JSON after the op (5 MB per app).

**Rationale**: last write wins per item field is the spec's rule (Decision 3); versioned ops let a client detect a gap and
reload, and keep updates small.

**Alternatives**: Yjs/CRDT (spec Decision 3 defers it). Whole-value replacement per write (large messages; loses concurrent
edits to different items).

## R6. Timers

**Decision**: table `app_timers`. A single scheduler keeps one `setTimeout` for the earliest `armed` timer, re-armed on every
insert, cancel and fire. Firing: set `status = 'firing'`, `fire_id` (stable for that firing), call the function in the
app's worker, then `fired`; a throw also ends as `fired` with the error kept. At boot, `firing` rows re-fire with the same
`fire_id`; overdue `armed` rows fire with `lateMs`. A disabled app's timers stay `armed` and are skipped until it is
enabled.

**Rationale**: meets "within 1 second" without a sweep; at-least-once with a stable id (spec Decision 11).

**Alternatives**: the heartbeat scheduler (15 s sweep, session-owned). A sweep every second (wasteful, still late).

## R7. Navigation order

**Decision**: config `navigation: { sidebar: string[], bottomBar: string[], more: string[] }` of item ids. Built-in ids are
the nav items' stable names (`chat`, `todos`, `calendar`, `notes`, `org`, `cron`, `limits`, `statistics`,
`auto-dispatch`, `hooks`, `logs`, `skills`, `settings`, `consoles`); apps are `app:<id>`. The dashboard merges each list
with the items that exist: listed first in list order, then the rest in default order. With no lists set, the order is
exactly today's. Settings writes the lists through the existing config save path.

**Alternatives**: per-item `order` numbers (hard to edit by hand, collisions). Storing order per device (operator wants one
order everywhere).

## R8. Webhook secrets and history

**Decision**: `app_webhook_secrets (app_id, name, secret, created_at)` with a 32-byte random secret, base64url; compared in
constant time. `app_webhook_calls` keeps the last 100 calls per webhook and 14 days (pruned on insert and daily), bodies
truncated to 64 KB, `Authorization` and `Cookie` masked. `/hooks/` is answered before the gateway's login gate, like
`/mcp`'s metadata (`G/gateway/request-handler.ts:143`), and only for a matching secret.

## R9. CLI transport

**Decision**: `hundredfold app` calls the gateway's HTTP API. Inside a session it uses `HUNDREDFOLD_GATEWAY_URL`, the token
and `HUNDREDFOLD_SESSION_ID` from the environment (`G/sessions/context.ts:929`); outside, `gatewayBaseUrl` and
`resolveServerToken` (`G/mcp/server.ts:45`). It sends `X-Hundredfold-Caller-Kind: cli` and `X-Hundredfold-Session-Id`.
`check` runs locally (it needs no gateway).
