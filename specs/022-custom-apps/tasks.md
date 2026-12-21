# Tasks: Custom Apps

**Input**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md),
[contracts/developer-api.md](contracts/developer-api.md), [contracts/example-meal-prep.md](contracts/example-meal-prep.md),
[quickstart.md](quickstart.md).

**Organization**: by the plan's nine phases, each one pull request into `feat/custom-apps`. A phase lists the user stories
and requirements it delivers. Tests are part of every phase (constitution Principle VI): branching logic, parsing, state
transitions and boundaries get behaviour tests; no snapshot tests.

Format: `[ID] [P?] [Story] Description`. `[P]` = can run in parallel with the other `[P]` tasks of its phase. `G/` =
`packages/hundredfold/src/`, `W/` = `packages/web/src/`, `T/` = `packages/hundredfold/template/`.

---

## Phase 1: App runtime core (US1, US2; FR-001–009, 014, 016, 035, 040)

**Goal**: an app folder with `app.tsx` (and other files) is discovered, built, enabled, and its server functions are
callable from HTTP and the CLI, running in the app's own worker.

**Independent test**: drop a two-file app in a sandbox's `apps/`; `hundredfold app enable`, `list`, `help` and a function
call work; the browser bundle served for it contains no server function body; a `while(true)` function times out without
stalling the gateway.

- [ ] T001 Add `acorn` to `packages/hundredfold` dependencies; create `G/apps/` with `paths.ts` (`<home>/apps`, per-app data
      dir outside it) and `config.ts` (`apps.enabled/disabled/settings`, `isAppEnabled`, fail-closed like
      `G/plugins/enablement.ts:18`); add `apps?` to `G/shared/config-types.ts` and the hot-reload list in
      `G/shared/config.ts:277`.
- [ ] T002 `G/apps/discovery.ts`: scan `<home>/apps/*/`, entry `app.{tsx,ts,jsx,js}`, one in-flight scan, an inventory row
      per folder (`ok | error | disabled`), id rules as plugins (`/^[a-z0-9][a-z0-9-]{1,38}$/`); watcher with debounce,
      ignoring `node_modules`, `.git`; any file change in a folder rebuilds that app only.
- [ ] T003 `G/apps/build.ts` (research R1): esbuild strip, acorn export scan (default, Panel, server members, internal
      markers, search, commands, webhooks, background, settings, skill, meta, shared handles), generate browser and gateway
      entry modules, bundle both; browser resolve plugin refuses `node:*` and `*.server.*` with the importer chain; only
      `@hundredfold/app`, `react`, `react/jsx-runtime` bare specifiers in the browser half. Cache by the stamps of every input
      file.
- [ ] T004 [P] Tests for T003 with adversarial apps: server body referenced from the page, `.server` file reached through
      two hops, re-exports, `export { x as default }`, an internal function referenced from the page, TypeScript-only
      syntax; assert on the bundle's contents (the body's text absent) and the error's chain, not on formatting.
- [ ] T005 `G/apps/worker-host.ts` and `G/apps/worker/entry.ts` (research R3): a Worker per app, lazy start, a message
      protocol for calls and `ctx` proxy requests, per-call deadline (30 s) that terminates the worker, replace on rebuild
      after in-flight calls settle, stop on disable and shutdown (5 s). The `ctx` for phase 1: `app`, `caller`, `settings`,
      `log`, `storage` (`app_kv`, `G/apps/storage.ts` after `G/plugins/storage.ts:19`), `host` (verbs moved from
      `G/plugins/host/` into `G/apps/host/`), `server`.
- [ ] T006 [P] Tests for T005: a call returns, a throw fails only that call with app and function named, a non-JSON return
      fails, a sync infinite loop times out while a second app's call completes, a rebuild mid-call finishes the old call
      on old code.
- [ ] T007 `G/gateway/apps-api.ts`: `GET /api/apps`, `GET /api/apps/<id>` (contracts §9; functions with `help` and
      `input`, internal ones omitted), `POST /api/apps/<id>/call/<fn>` (caller kind and session id from headers, internal
      functions 404 like unknown ones), `POST /api/apps/<id>/enabled`, the browser bundle at
      `GET /api/apps/<id>/client.js`, files under `assets/` and `icon.svg`; dispatched beside `G/gateway/api.ts:5217`.
      Start the runtime beside `G/gateway/server.ts:1306`.
- [ ] T008 `G/cli/app.ts` and the `app` group in `packages/hundredfold/bin/hundredfold.ts` (research R9): `list`, `<id> help`,
      `<id> <fn>` with flags and `--json`, `enable`, `disable`, `check` (compile only in this phase, through `runAppCheck`
      in `G/apps/check.ts`, which stream C extends). Exit codes and
      messages per contracts §8.
- [ ] T009 [P] Tests for T007–T008: unknown and disabled apps answer alike; flags parse to numbers and booleans; the caller
      reaches `ctx.caller` with kind `cli` and the session id.

---

## Phase 2: Shared data (US3; FR-010–013)

**Goal**: `shared.value/list/map` live across pages, workers and the CLI, persisted.

**Independent test**: two socket clients and a worker see an op within 1 s; restart keeps the data; a gap reloads.

- [ ] T010 `G/apps/migrate.ts`: `app_shared`, `app_shared_version` (data-model); call it from `G/shared/db.ts` beside `:279`.
- [ ] T011 `G/apps/shared-store.ts` (research R5): declare (kind fixed per key, load error on conflict), ops in one
      transaction with the version bump, 8-character item ids, 5 MB per-app cap, snapshot read, change listeners.
- [ ] T012 [P] Tests for T011: every op, patch-only `update`, two writers to different fields of one item both win, cap
      refusal names the cap, kind conflict, key isolation between apps.
- [ ] T013 `G/gateway/apps-shared-ws.ts`: `/api/apps/<id>/shared` socket at the upgrade switch (`G/gateway/server.ts:1211`),
      same gate and origin check as the plugin events socket; snapshot then `SharedChange` messages (contracts §9).
      `GET /api/apps/<id>/shared/<key>`.
- [ ] T014 Worker side: a live copy of the app's shared data, synchronous reads, writes as messages (T005 protocol).
- [ ] T015 CLI `hundredfold app <id> state [key]`.

---

## Phase 3: Dashboard host (US1, US7; FR-025, 027, 030–032, 036, 037)

**Goal**: apps appear in the dashboard: rail item with icon, panel as a sidebar section, full view as a tab, live data,
Settings › Apps.

**Independent test**: Playwright on a sandbox drives quickstart steps 7–9 on desktop and phone.

- [ ] T016 `W/apps/sdk/`: the `@hundredfold/app` module: re-export the plugin SDK's React, UI primitives and icons
      (`W/plugins/sdk/sdk-ui.d.ts:33`), plus `shared` handles (browser side, over the T013 socket), `useShared`, `internal`
      (a marker), `AppLink`, `openTab`, `useAppPath`, conforming to the published types of T048.
- [ ] T017 `W/apps/loader.ts`: fetch `client.js` on first open only (FR-037), reuse the import rewrite of
      `W/plugins/runtime-loader.ts:52` with the new specifier set, error boundary per app view.
- [ ] T018 `W/apps/nav-items.ts`: app items from `GET /api/apps` (name, icon, has panel, has full view) without loading
      code; SVG icons fetched, cleaned (no script, handlers, external refs, foreignObject; 16 KB cap) and drawn inline in
      `currentColor` (FR-027), fallback to `lookupIcon` (`W/components/ui/icon.tsx:94`).
- [ ] T019 Rail behaviour: an app with a panel is a section (`W/components/shell/shell-section.tsx:56`,
      `W/components/pill-nav.tsx:236`); without one, pressing opens or focuses its tab; drag into the tabs via
      `openTabDragProps` (`W/routes/chat/layout/pane-tab-dnd.ts:81`).
- [ ] T020 `AppTab` kind in `W/hooks/use-chat-tabs.ts:24`, routed at `/apps/<id>/*`, icon and name on the tab; phone: the
      app's entry opens the full view, or the panel full screen when there is none.
- [ ] T021 `W/routes/settings/apps/`: list (status, errors, warnings, background state), enable toggle, open folder, the
      settings form from the app's declared settings (FR-036; secret values never sent back), delete data.
- [ ] T022 [P] Tests: SVG cleaning (script, `on*`, `href` to http, oversize), rail press open/fold/tab, lazy load (no
      `client.js` request before first open), settings form type refusal.

---

## Phase 4: Timers and sessions (US4, US6; FR-017–020)

**Independent test**: with a fake clock, timers fire once within 1 s, late after downtime, again with the same `fireId`
after a crash mid-call, never while the app is disabled; a side session's completion calls the app's callback.

- [ ] T023 `app_timers` and `G/apps/timers.ts` (research R6), clock injected; `ctx.timers.at/after/cancel/list`; 100-armed
      cap; key replacement; prune.
- [ ] T024 [P] Tests for T023 covering every case in the independent test, plus two timers due at once.
- [ ] T025 `ctx.sessions.message` through `claimSessionDelivery` (`G/sessions/registry.ts:3180`), returning
      `{ delivered, reason }` for ended or unknown sessions.
- [ ] T026 `ctx.sessions.start` with `quick` and `agent` presets through `spawnSession` (`G/gateway/spawn-session.ts:318`);
      app provenance and callback metadata; the completion branch in `G/sessions/callbacks.ts:120` calls the callback with
      `SideSessionResult`, not when the app is disabled. The quick preset's default model is a config value.
- [ ] T027 [P] Tests for T025–T026, and CLI `hundredfold app <id> timers`.

---

## Phase 5: Webhooks and background task (FR-033, 034, 038, 039)

**Independent test**: quickstart steps 12–13.

- [ ] T028 `app_webhook_secrets`, `app_webhook_calls`; `G/gateway/hooks-api.ts`: `/hooks/<app>/<name>/<secret>` answered
      before the login gate (research R8), constant-time compare, 404 for any miss, body cap on bytes received (not
      Content-Length), 60 a minute per app (429), the handler in the worker with the 30 s limit, reply mapping
      (contracts §7b), history row per call with masking and pruning.
- [ ] T029 CLI `hundredfold app <id> webhooks [--rotate <name>] [--history <name>] [--json]`; Settings › Apps webhooks
      sub-screen: addresses (copy, rotate) and the history list with a detail view.
- [ ] T030 `G/apps/background.ts`: supervisor carried over from `G/plugins/watcher-supervisor.ts` (backoff from 1 s, cap 5,
      5 s stop), `ctx.signal`, `ctx.sleep`; start on enable and boot, restart on rebuild, state on the inventory row.
- [ ] T031 [P] Tests: wrong secret, rotation, chunked body over the cap, rate cap, history masking and pruning, a
      background task that crashes six times, one that ignores stop.

---

## Phase 6: Search and commands (US5; FR-021, 022)

- [ ] T032 Gateway: `GET /api/search/global` (`G/gateway/search-api.ts:224`) asks each enabled app with `search` in its worker
      with a 300 ms budget and an abort signal, at most 10 results each, grouped under the app.
- [ ] T033 Web: app results in global search open the app's full view at the result's path; app `commands` registered
      through `useRegisterCommands` (`W/lib/commands/registry.ts:62`) as "<App>: <title>", loading the app's code on run.
- [ ] T034 [P] Tests: a slow and a throwing app do not delay or break other results.

---

## Phase 7: Navigation order (US7; FR-028, 029)

- [ ] T035 `navigation.sidebar/bottomBar/more` in config (research R7); `W/lib/nav.ts:88` rewritten to merge the lists with
      existing items; with no lists, today's order exactly.
- [ ] T036 Phone bottom bar (`W/components/chat/mobile-tab-bar.tsx:46`): five places, More last; More screen
      (`W/routes/more/page.tsx:145`) in its list's order.
- [ ] T037 Settings: a navigation editor with three reorderable lists (drag and keyboard), writing config.
- [ ] T038 [P] Tests: merge rules (unknown ids skipped, unlisted items appended, disabled app keeps its place), default
      equals today's order; Playwright on desktop and phone.

---

## Phase 8: Check, skill, docs, example (FR-015, 024, 041, 042; SC-001, SC-007)

- [ ] T039 `typescript` and `oxlint` as optional dependencies; `check` type-checks (temporary tsconfig outside the app,
      research R4) and lints with `packages/hundredfold/app-sdk/lint/` (an oxlint JS plugin, rules in FR-041); output per
      contracts §8; skipped parts reported as skipped.
- [ ] T040 [P] Tests: each lint rule fires on a bad file and not on the example; a type error is reported with file and line.
- [ ] T041 `T/skills/create-app/SKILL.md` (FR-015); `T/CLAUDE.md`: one line and one owner-table row (FR-042, `:35`, `:47`).
- [ ] T042 `examples/apps/meal-prep/` from contracts/example-meal-prep.md, split into `app.tsx`, `steps.ts`,
      `printer.server.ts`, `ui/StepRow.tsx`, `icon.svg`; passes `check`.
- [ ] T043 `docs/apps.md` from contracts/developer-api.md.
- [ ] T044 Run [quickstart.md](quickstart.md) end to end on a sandbox; screenshots on the integration PR. SC-001: a fresh
      agent session given only the skill and one paragraph builds a working app that passes `check`.

---

## Phase 9: Remove plugins (FR-023, 026)

- [ ] T045 Delete `G/plugins/`, `G/gateway/plugins-api.ts`, `plugins-admin-api.ts`, `plugin-events-ws.ts` and their wiring,
      `W/plugins/` (after the SDK parts moved in T016), `W/contrib/` if nothing else reads it, `W/routes/settings/plugins/`,
      `docs/plugins.md`, `examples/plugins/`; remove `plugins?` from config types.
- [ ] T046 Migration: drop `plugin_kv`; remove the `plugins:` section from `config.yaml` on boot; log once and show one
      Settings notice when a `plugins/` folder or section was found (folders left on disk).
- [ ] T047 Fix every comment and doc line the removal falsifies (constitution Principle VIII); grep for "plugin".

---

## Dependencies

1 → 2 → (4, 5); 1 → 3 → (6, and the app part of 7); 7's built-in part needs nothing; 8's T044 needs 1–7; 9 needs 8.
Phase numbers name capabilities; the streams below decide who builds what and when.

## Streams (at most three at once)

Three streams run from the start, one producer each, each on its own branch line into `feat/custom-apps`. A stream
merges its phases into the integration branch one pull request at a time and takes the others' merged work by
rebasing on `origin/feat/custom-apps`, never `main`. Seams between streams are the contracts, which are fixed; a stream
that needs another's code before it lands builds against the contract (fixtures of contracts §9 responses, the
published types of T048) and runs its live test once the other side has merged.

| Stream | Owns | Order | Waits on |
|---|---|---|---|
| **A, gateway** | `G/apps/` (except `check.ts`), `G/gateway/apps-*`, `G/gateway/hooks-api.ts`, `G/cli/app.ts` | T001–T009 (phase 1) → T010–T015 (2) → T023–T027 (4) → T028, T030, T031 and the CLI half of T029 (5) → T032 (6, gateway) | nothing |
| **B, web** | `packages/web/src/` | T035–T038 (7, built-in items first) → T016–T022 (3) → T033–T034 (6, web), the Settings half of T029 (5), app items in 7 | T048 for SDK types; A's T007 merged before 3's live test; A's T013 merged before `useShared` is live-tested |
| **C, tooling and docs** | `packages/hundredfold/app-sdk/`, `G/apps/check.ts`, `T/`, `examples/apps/`, `docs/apps.md` | T048 → T039–T040 (8, check) → T041 → T042 → T043 → T044 (all merged) → T045–T047 (9) | A's T003 merged before `check` wires the compile step; everything before T044 and phase 9 |

- [ ] T048 [C] `packages/hundredfold/app-sdk/index.d.ts`: the published types of `@hundredfold/app`, written from
      contracts/developer-api.md before anything else in stream C, so stream B's SDK (T016) and the example (T042) are
      written against the same types. A type-level test compiles the example from contracts/example-meal-prep.md.

Shared files and who edits them, to keep the streams' pull requests from colliding:

- `G/shared/config-types.ts` and the hot-reload list in `G/shared/config.ts`: A adds `apps?` (T001), B adds
  `navigation?` (T035). Each adds only its own key.
- `bin/hundredfold.ts`: A adds the `app` group once (T008); `check` dispatches to `runAppCheck` in `G/apps/check.ts`,
  which A creates as compile-only and C extends with types and lint (T039).
- Settings › Apps (`W/routes/settings/apps/`): B only. Webhook routes and history are A's; their sub-screen is B's.
- `tasks.md`: each stream ticks only its own tasks.

Review: phase 1 and phase 9 go to the principal reviewer (isolation boundary; deletion), the rest to the senior reviewer
unless they touch auth or the webhook gate (T028), which also go to the principal reviewer.

## Implementation strategy

MVP is phases 1–3: an agent writes an app, enables it, and it runs with live data in the dashboard (US1–US3). Each later
phase adds one capability, each with its consumer in the example. Plugins are removed last, once nothing needs them.
