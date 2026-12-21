# Tasks: Custom Apps

**Input**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md),
[contracts/developer-api.md](contracts/developer-api.md), [contracts/example-meal-prep.md](contracts/example-meal-prep.md),
[quickstart.md](quickstart.md).

**Organization**: by the plan's phases. Each stream's part of a phase is one pull request into `feat/custom-apps` (see
Streams). A phase lists the user stories and requirements it delivers. Tests are part of every phase (constitution
Principle VI): branching logic, parsing, state transitions and boundaries get behaviour tests; no snapshot tests.

Format: `[ID] [P?] [Stream] [Story] Description`. `[P]` = can run in parallel with the other `[P]` tasks of its phase.
`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`, `T/` = `packages/hundredfold/template/`.

---

## Phase 1a: Build (stream A; US2; FR-001–003, 008, 040)

**Goal**: an app folder is discovered, split and described without running its code.

**Independent test**: the adversarial apps of T004 build or fail as stated; `runAppCheck` on the example prints its
exports and the literal description.

- [x] T001 [A] Dependencies, once for the whole feature: `acorn` in `packages/hundredfold` dependencies, `typescript` and
      `oxlint` as optional dependencies (research R4), `app-sdk/` added to the package's `files`; one lockfile change.
      Create `G/apps/` with `paths.ts` (`<home>/apps`, per-app data dir outside it) and `config.ts`
      (`apps.enabled/disabled/settings/sessions`, `isAppEnabled`, fail-closed like `G/plugins/enablement.ts:18`); add
      `apps?` to `G/shared/config-types.ts` and the hot-reload list in `G/shared/config.ts:277`.
- [x] T002 [A] `G/apps/discovery.ts`: scan `<home>/apps/*/`, entry `app.{tsx,ts,jsx,js}`, one in-flight scan, an inventory
      row per folder (`ok | error | disabled`), id rules as plugins (`/^[a-z0-9][a-z0-9-]{1,38}$/`); watcher with
      debounce, ignoring `node_modules`, `.git`; any file change in a folder rebuilds that app only.
- [x] T003 [A] `G/apps/build.ts` (research R1): strip, acorn parse, splice the browser and gateway entries by node offsets,
      bundle each with esbuild from contents with the real `resolveDir`; in the browser build `node:*` and `*.server.*`
      external and side-effect free; then the metafile check of the browser output: every import left in
      `outputs[*].imports` (static or dynamic) other than `@hundredfold/app`, `react`, `react/jsx-runtime` fails the load,
      with the chain through inputs that contributed to the output; a browser half still referencing a removed export's
      name is a load error. Load errors for a non-literal or
      re-exported `server` and a re-exported default. Cache by the stamps of every input file; `build` hash per browser
      half.
- [x] T004 [P] [A] Tests for T003, asserting on bundle contents and error chains, not formatting: a server body referenced
      from the page; a `.server` file reached directly, through two hops and by dynamic
      `import()` (each refused, with its chain); server code importing `node:fs` and a `.server`
      file (loads, neither in the browser output); a top-level helper only the server uses (dropped); a server-only
      top-level call (kept in both halves, documented); `export { x as default }`; a re-exported `server` (load error);
      an internal function referenced from the page (no stub); a page reading `settings` (load
      error); TypeScript-only syntax.
- [x] T005 [A] `G/apps/describe.ts` (research R1a): read `meta`, `settings`, `skill`/`SKILL.md` (both is an error), shared
      handles, `commands`, `webhooks` and `server` members as literals, else a load error naming the export; help from
      leading doc comments; `input` sliced from the original source through the transform's source map, same-file type
      aliases and interfaces expanded, failure prints none. Tests: each literal rule, each refusal, alias expansion, an
      imported type printed by name.
- [x] T006 [A] `G/apps/migrate.ts` with `app_kv` (data-model), called from `G/shared/db.ts` beside `:279`;
      `G/apps/storage.ts` after `G/plugins/storage.ts:19`. Later phases add their tables to this file.
- [x] T007 [A] `G/apps/check.ts`: `runAppCheck(pathOrId, opts)`, compile-only (both halves through T003, the description
      through T005, exports listed in the contracts §8 format). Stream C extends it (T039).

## Phase 1b: Run (stream A; US1, US2; FR-004–007, 009, 014, 016, 035, 036)

**Goal**: an enabled app's server functions are callable over HTTP and the CLI, each app's server code in its own worker.

**Independent test**: drop a two-file app in a sandbox's `apps/`; `hundredfold app enable`, `list`, `help` and a function
call work; `client.js` contains no server function body; a `while(true)` function times out while a second app's call and
`GET /api/status` answer; a flood of un-awaited writes leaves the gateway responsive.

- [x] T008 [A] `G/apps/worker-host.ts` and `G/apps/worker/entry.ts` (research R3): a Worker per app with
      `resourceLimits`, lazy start, a message protocol for calls and `ctx` requests, concurrent calls with a 30 s
      deadline on the main thread, the termination table (other calls `worker-stopped`; collateral timer and background
      hooks for phases 4 and 5 as callbacks), unstable after 5 timeouts or crashes in 10 minutes (rebuild, disable and
      shutdown do not count), overlapping old and new workers on a
      rebuild, stop on disable and data deletion (5 s) and on shutdown (2 s for all apps together). Back-pressure: 256 unacknowledged `ctx` requests, 10,000 waiting,
      then `backpressure`; on the main thread a per-app request queue served round robin for at most 4 ms a loop turn,
      then `setImmediate` (research R5). The `ctx` for this phase: `app`, `caller`, `settings` (resolved), `log`, `storage`, `host`
      (verbs moved from `G/plugins/host/` into `G/apps/host/`, plugins importing them from there until phase 9, `notify`
      as `notify(message, level)`), `server`. The worker entry is built by the package build; the host takes its path.
- [x] T009 [P] [A] Tests for T008 against real workers (entry built in a vitest `globalSetup`): a call returns; a throw fails
      only that call with app and function named; a non-JSON return fails; a sync infinite loop times out while a second
      app's call completes, and a concurrent call on the same app fails `worker-stopped` and is not re-run; a rebuild
      mid-call finishes the old call on old code while a new call runs new code; 100,000 un-awaited writes keep the main
      thread's event-loop delay under 50 ms at p99 and end in `backpressure` or completion, not unbounded memory; 5
      timeouts in 10 minutes mark the app unstable, and 10 rebuilds in a minute do not.
- [x] T010 [A] `G/gateway/apps-api.ts` (contracts §9, research R10): list, describe, call (caller kind and session id from
      headers; internal and unknown 404 alike), enabled, `client.js?build=`, `assets/`, `icon.svg` (bytes, 16 KB cap and the headers
      of research R14; drawing it safely is the dashboard's, T023),
      settings GET/PUT (research R12: validation by declared type, secrets never returned, kept when left out), delete
      data, reveal; dispatched beside `G/gateway/api.ts:5217`. Operator-only routes through one `appAdminAction` in
      `G/gateway/control-plane-routes.ts`; every route literal in `G/gateway/private-read-rules.ts`. `GET /api/config`
      omits `apps.settings` from its document (`G/gateway/config-payload.ts`, research R12). Start the runtime beside
      `G/gateway/server.ts:1306`.
- [x] T011 [A] Events (research R13): `apps:changed` and `app:notice` in `packages/gateway-events` (types and payload
      guards), emitted on scan, build, enable, disable, error and `notify`.
- [x] T012 [A] `G/cli/app.ts` and the `app` group in `packages/hundredfold/bin/hundredfold.ts` (research R9): `list`,
      `<id> help`, `<id> <fn>` with flags and `--json`, `enable`, `disable`, `purge --yes`, `check` (through
      `runAppCheck`). Exit codes and messages per contracts §8. Refuses reserved app ids and function names at load (§8).
- [x] T013 [P] [A] Tests for T010–T012: unknown and disabled apps answer alike; the authority table row by row (a
      capability-bound session may enable and call, is refused settings save, rotate, delete data and reveal; an
      unidentified tool is refused all); `private-read-rules.test.ts` passes; a secret setting is absent from the settings
      GET and from `GET /api/config`; a `GET /api/config` then whole-document `PUT` leaves `apps.settings` (secret and
      plain values) exactly as stored; a wrong-typed setting is refused with its key; flags parse to numbers and booleans;
      the caller reaches `ctx.caller` with kind `cli` and the session id.

---

## Phase 2: Shared data (stream A; US3; FR-010–013)

**Goal**: `shared.value/list/map` live across pages, workers and the CLI, persisted.

**Independent test**: two socket clients and a worker see an op within 1 s; restart keeps the data; a gap reloads.

- [x] T014 [A] `app_shared`, `app_shared_items` and `app_shared_version` in `G/apps/migrate.ts` (data-model).
- [x] T015 [A] `G/apps/shared-store.ts` (research R5): declare (kind fixed per key, load error on conflict), ops in one
      transaction on the affected row with the version bump and `bytes` delta, one row per list item or map entry, sparse
      `pos` with midpoint moves, 8-character item ids, 5 MB per-app and 256 KB per-value caps, parsed data kept in memory
      for snapshots, change listeners.
- [x] T016 [P] [A] Tests for T015: every op, patch-only `update`, two writers to different fields of one item both win, cap
      refusal names the cap, kind conflict, key isolation between apps.
- [x] T017 [A] `G/gateway/apps-shared-ws.ts`: `/api/apps/<id>/shared` socket at the upgrade switch
      (`G/gateway/server.ts:1211`), same gate and origin check as the plugin events socket; snapshot then `SharedChange`
      messages; `GET` and `POST /api/apps/<id>/shared/<key>` (the page's write path, contracts §9).
- [x] T018 [A] Worker side: a live copy of the app's shared data, synchronous reads, writes as `ctx` requests (T008).
- [x] T019 [A] CLI `hundredfold app <id> state [key]`.
- [x] T020 [P] [A] Tests for T017–T019: a socket client that misses a version reloads the snapshot; the worker's copy sees
      a page write before its next call returns; a write through the POST route reaches a second socket client; 409 and
      413 from the route; 100,000 un-awaited `update`s from a worker on a 30,000-item list while a second app's call
      completes and the event-loop delay stays under 50 ms at p99; a `move` into a full gap renumbers and keeps order.

---

## Phase 3: Dashboard host (stream B; US1, US7; FR-025, 027, 030–032, 036, 037; SC-002)

**Goal**: apps appear in the dashboard: rail item with icon, panel as a sidebar section, full view as a tab, live data,
reload on edit, Settings › Apps.

**Independent test**: Playwright on a sandbox drives quickstart steps 7–9 on desktop and phone.

- [x] T021 [B] `W/apps/sdk/`: **move** (`git mv`) the plugin SDK (`W/plugins/sdk/`) here as the `@hundredfold/app` module,
      leaving re-exports in `W/plugins/sdk/` for plugins until phase 9; add `shared` handles (browser side: reads from the
      T017 socket's copy, writes as `POST` ops), `useShared`, `internal` (a marker), `AppLink`, `openTab`, `useAppPath`,
      conforming to the published types of T047.
- [x] T022 [B] `W/apps/loader.ts`: **move** the import rewrite of `W/plugins/runtime-loader.ts:52` here (re-export left
      behind), with the new specifier set; fetch `client.js?build=` on first open only (FR-037); error boundary per app
      view.
- [x] T023 [B] `W/apps/nav-items.ts`: app items from `AppRow` (name, icon, `hasPanel`, `hasPage`, commands) without
      loading code; `icon.svg` fetched and drawn as an image, never inline (research R14): a theme-coloured mask when it
      uses `currentColor` or names no colour, else an `img`; fallback to `lookupIcon`
      (`W/components/ui/icon.tsx:94`).
- [x] T024 [B] Rail behaviour: an app with a panel is a section (`W/components/shell/shell-section.tsx:56`,
      `W/components/pill-nav.tsx:236`); without one, pressing opens or focuses its tab; drag into the tabs via
      `openTabDragProps` (`W/routes/chat/layout/pane-tab-dnd.ts:81`).
- [x] T025 [B] An `apps:<id>` tab kind in the shell tab registry (`W/components/shell/tabs/registry.ts`, `app-tabs.ts`,
      `app-tab-view.tsx`), routed at `/apps/<id>/*`, icon and name on the tab; phone: the app's entry opens the full view,
      or the panel full screen when there is none.
- [x] T026 [B] Reload on edit (research R13, SC-002): on `apps:changed`, refetch the list; an open view or panel whose
      `build` changed re-imports `client.js?build=<new>` and remounts; an app that went to `error` shows its error in the
      boundary.
- [x] T027 [B] `W/routes/settings/apps/`: list (status, errors, warnings, background state), enable toggle, open folder,
      the settings form from the schema (FR-036; secrets shown as set or not, never filled), delete data.
- [x] T028 [P] [B] Tests: the icon (which way it is drawn; malformed, oversize and missing files draw the fallback;
      nothing from the file in the document; in a browser a hostile file makes no request and runs nothing); rail press open/fold/tab; lazy load (no `client.js` request before first open); an `apps:<id>`
      tab beside `app:settings` for an app named `settings`; reload on a changed `build` keeps shared data; settings form
      refusal shown with its key.

---

## Phase 4: Timers and sessions (stream A; US4, US6; FR-017–020)

**Independent test**: with a fake clock, timers fire once within 1 s, late after downtime, again with the same `fireId`
after a crash mid-call and after a collateral worker stop, never while the app is disabled or failing to load; a side session's completion
calls the app's callback.

- [ ] T029 [A] `app_timers` and `G/apps/timers.ts` (research R6), clock injected; `ctx.timers.at/after/cancel/list`;
      100-armed cap; key replacement; prune; timers due while the app cannot run (disabled, failing to load, unstable,
      not yet built) stay `armed` and fire late once it can; the collateral re-fire from T008's hook (at most 3, then `fired` with
      `worker-stopped`).
- [ ] T030 [P] [A] Tests for T029 covering every case in the independent test, plus two timers due at once, a timer
      whose own call times out (`fired`, `timeout`, not retried), and a broken `app.tsx` saved while a timer is due (held,
      then fired late with the same payload once the file is fixed).
- [ ] T031 [A] `ctx.sessions.message` through `claimSessionDelivery` (`G/sessions/registry.ts:3180`), returning
      `{ delivered, reason }` for ended or unknown sessions.
- [ ] T032 [A] `ctx.sessions.start` (research R11) through `spawnSession` (`G/gateway/spawn-session.ts:318`): a `quick`
      option on `SpawnSessionInput` carried to the engine adapter, which runs with no tools and a short system prompt
      through its CLI's flags where it can (Claude first; flags taken from the installed CLI's `--help`, argv tested), else
      a plain session plus a warning on the app's row; model `apps.sessions.quickModel`, low effort, archived after its
      callback; `agent` with the given employee and model; app provenance and callback metadata; the completion branch in `G/sessions/callbacks.ts:120`
      calls the callback with `SideSessionResult`, not when the app is disabled.
- [ ] T033 [P] [A] Tests for T031–T032, and CLI `hundredfold app <id> timers`.

---

## Phase 5: Webhooks and background task (gateway: stream A; Settings: stream B; FR-033, 034, 038, 039)

**Independent test**: quickstart steps 12–13.

- [ ] T034 [A] `app_webhook_secrets`, `app_webhook_calls`; `G/gateway/hooks-api.ts`: `/hooks/<app>/<name>/<secret>`
      answered before the login gate (research R8), constant-time compare, 404 for any miss, body cap on bytes received
      (not Content-Length), 60 a minute per app (429), the handler in the worker with the 30 s limit, reply mapping
      (contracts §7b), history row per call with masking and pruning; the webhook routes of contracts §9 (list, rotate,
      calls, call). Principal review.
- [ ] T035 [A] CLI `hundredfold app <id> webhooks [--rotate <name>] [--history <name>] [--json]`.
- [ ] T036 [A] `G/apps/background.ts`: supervisor carried over from `G/plugins/watcher-supervisor.ts` (backoff from 1 s, cap
      5, 5 s stop, 2 s at gateway shutdown), `ctx.signal`, `ctx.sleep`; start on enable and boot, restart on rebuild, collateral restart from T008's
      hook without counting; state on the inventory row.
- [ ] T037 [P] [A] Tests: wrong secret, rotation, chunked body over the cap, rate cap, history masking and pruning, a
      background task that crashes six times, one that ignores stop, a collateral restart that does not count.
- [ ] T038 [B] Settings › Apps webhooks sub-screen: addresses (copy, rotate) and the history list with a detail view, on
      the T034 routes.

---

## Phase 6: Search and commands (gateway: stream A; web: stream B; US5; FR-021, 022)

- [ ] T039 [A] `GET /api/search/global` (`G/gateway/search-api.ts:224`) gains `apps` (contracts §9): each enabled app with
      `search` asked in its worker with a 300 ms budget and an abort signal, never stopping the worker; at most 10 results.
- [ ] T040 [P] [A] Tests: a slow and a throwing app do not delay or break other results; a slow search leaves the app's
      background task running.
- [ ] T041 [B] App results in global search open the app's full view at the result's path; app `commands` from `AppRow`
      registered through `useRegisterCommands` (`W/lib/commands/registry.ts:62`) as "<App>: <title>", loading the app's
      code on run.
- [ ] T042 [P] [B] Tests for T041.

---

## Phase 7: Navigation order (stream B; US7; FR-028, 029)

- [x] T043 [B] `navigation.sidebar/bottomBar/more` in config (research R7; `navigation?` in `G/shared/config-types.ts`);
      `W/lib/nav.ts:88` rewritten to merge the lists with existing items; with no lists, today's order exactly.
- [x] T044 [B] Phone bottom bar (`W/components/chat/mobile-tab-bar.tsx:46`): five places, More last; More screen
      (`W/routes/more/page.tsx:145`) in its list's order.
- [x] T045 [B] Settings: a navigation editor with three reorderable lists (drag and keyboard), writing config.
- [x] T046 [P] [B] Tests: merge rules (unknown ids skipped, unlisted items appended, disabled app keeps its place), default
      equals today's order; Playwright on desktop and phone. App items join once T023 has merged.

---

## Phase 8: Check, skill, docs, example (stream C; FR-015, 024, 041, 042; SC-001, SC-007)

- [x] T047 [C] `packages/hundredfold/app-sdk/index.d.ts`: the published types of `@hundredfold/app`, from
      contracts/developer-api.md (including `AppStorage`, `AppHost` and the record types it names), first in stream C.
      A type-level test compiles the example of contracts/example-meal-prep.md against it.
- [x] T048 [C] `check` type-checks (temporary tsconfig outside the app, research R4) and lints with
      `packages/hundredfold/app-sdk/lint/` (an oxlint JS plugin, rules in FR-041 plus `no-top-level-effects`, research
      R1), extending `runAppCheck` (T007); output per contracts §8; a missing optional tool reported as skipped. Also
      `hundredfold-app/server-call-needs-ctx` (gateway code calling `server.x(input)` without `ctx`) and reserved app
      ids and function names (§8).
- [x] T049 [P] [C] Tests: each lint rule fires on a bad fixture and not on a good one (fixtures of its own, not the
      example); a type error is reported with file and line.
- [x] T050 [C] `T/skills/create-app/SKILL.md` (FR-015), saying where gateway-only setup goes and that described exports
      are literals; `T/CLAUDE.md`: one line and one owner-table row (FR-042, `:35`, `:47`).
- [x] T051 [C] `examples/apps/meal-prep/` from contracts/example-meal-prep.md, split into `app.tsx`, `steps.ts`,
      `printer.server.ts`, `ui/StepRow.tsx`, `icon.svg`; passes `check` with types and lint.
- [x] T052 [C] `docs/apps.md` from contracts/developer-api.md.
- [ ] T053 [C] Run [quickstart.md](quickstart.md) end to end on a sandbox once phases 1–7 have merged; screenshots on the
      integration PR. SC-001: a fresh agent session given only the skill and one paragraph builds a working app that
      passes `check`.

---

## Phase 9: Remove plugins (stream C; FR-023, 026)

- [ ] T054 [C] Delete `G/plugins/`, `G/gateway/plugins-api.ts`, `plugins-admin-api.ts`, `plugin-events-ws.ts` and their
      wiring, the re-exports T021 and T022 left in `W/plugins/`, `W/contrib/` if nothing else reads it,
      `W/routes/settings/plugins/`, `docs/plugins.md`, `examples/plugins/`, `plugins:changed` and `plugin:notice`; remove
      `plugins?` from config types. Principal review.
- [ ] T055 [C] Migration: drop `plugin_kv`; remove the `plugins:` section from `config.yaml` on boot; log once and show one
      Settings notice when a `plugins/` folder or section was found (folders left on disk).
- [ ] T056 [C] Fix every comment and doc line the removal falsifies (constitution Principle VIII); grep for "plugin".

---

## Dependencies

1a → 1b → 2 → (4, 5 gateway); 1b → 3 → (5 Settings, 6 web, app items in 7); 1b → 6 gateway; 7's built-in part needs
nothing; 8's T048 needs 1a; T053 needs 1–7; 9 needs T053.

## Streams (at most three at once)

Three streams run from the start, one producer each, each on its own branch line into `feat/custom-apps`. A stream merges
its part of a phase into the integration branch one pull request at a time and takes the others' merged work by rebasing
on `origin/feat/custom-apps`, never `main`. Where a stream needs another's code before it has merged, it builds against
the contracts (fixtures of contracts §9 responses and events, the published types of T047) and runs its live test once
the other side has merged.

| Stream | Order | Waits on |
|---|---|---|
| **A, gateway** | 1a (T001–T007) → 1b (T008–T013) → 2 (T014–T020) → 4 (T029–T033) → 5 gateway (T034–T037) → 6 gateway (T039–T040) | nothing |
| **B, web** | 7 built-in (T043–T046) → 3 (T021–T028) → 6 web (T041–T042) → 5 Settings (T038) → app items in 7 | T047 for T021's types; 1b (T010, T011) merged before 3's live test; T017 merged before `useShared` is live-tested; T010's settings and delete routes and T036's background state before T027's live test; T034 before T038; T039 before T041's live test |
| **C, tooling and docs** | T047 → T048–T049 → T050 → T051 → T052 → T053 → 9 (T054–T056) | 1a merged before T048 (it extends T007's `runAppCheck`); phases 1–7 merged before T053; T053 before 9 |

**Who edits what**, so the streams' pull requests do not collide:

| Path | Stream |
|---|---|
| `G/apps/` except `check.ts`'s type and lint parts; `G/apps/host/` and the move out of `G/plugins/host/` | A |
| `G/apps/check.ts` | A creates it (T007); C extends it (T048) after 1a has merged |
| `G/gateway/` (`apps-api.ts`, `apps-shared-ws.ts`, `hooks-api.ts`, `api.ts`, `server.ts`, `search-api.ts`, `control-plane-routes.ts`, `private-read-rules.ts`, `config-payload.ts`), `G/shared/db.ts`, `G/sessions/callbacks.ts`, `G/gateway/spawn-session.ts`, the engine adapters in `G/engines/` (T032), `G/cli/app.ts`, `bin/hundredfold.ts` | A |
| `packages/hundredfold/package.json`, `pnpm-lock.yaml` | A, once, in T001 (all three dependencies and `files`); nobody else |
| `packages/gateway-events` | A (T011); C removes the plugin events in T054 |
| `G/shared/config-types.ts`, `G/shared/config.ts` | A adds `apps?` (T001), B adds `navigation?` (T043); each only its key |
| `packages/web/` (all of `src/`, `vite.config.ts`, `vitest.config.ts`, `tsconfig.json`, `package.json`) | B, except the deletions of T054 |
| `packages/hundredfold/app-sdk/`, `T/`, `examples/apps/`, `docs/apps.md` | C |
| `G/plugins/`, `W/plugins/`, `W/contrib/`, plugin docs and examples | untouched until phase 9 (C), except A's host-verb move and B's SDK and loader moves |
| `tasks.md` | each stream ticks only its own tasks |

**Review**: 1a, 1b, T034 (an unauthenticated route) and phase 9 go to the principal reviewer; the rest to the senior
reviewer.

## Implementation strategy

MVP is phases 1–3: an agent writes an app, enables it, and it runs with live data in the dashboard (US1–US3). Each later
phase adds one capability, each with its consumer in the example. Plugins are removed last, once nothing needs them.
