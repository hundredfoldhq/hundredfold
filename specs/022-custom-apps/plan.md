# Implementation Plan: Custom Apps

**Branch**: `spec/custom-apps` | **Date**: 2026-12-21 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/022-custom-apps/spec.md`. Every gate question is answered (spec, Questions for
the gate). The developer API is [contracts/developer-api.md](contracts/developer-api.md), with a full example app in
[contracts/example-meal-prep.md](contracts/example-meal-prep.md). Calls made in planning are in [research.md](research.md).

## Summary

Apps replace plugins. An app is a folder in `<instance home>/apps/<id>/` whose entry file, `app.tsx`, exports what the app
is: a full view, a panel, server functions, shared data, webhooks, a background task, search, palette commands, settings
and a skill. It may import other files; `*.server.ts` files are gateway-only. The gateway bundles each app twice with the
esbuild it already ships (a browser half and a gateway half), splitting the entry file's exports with a small parser, and
runs the gateway half in a **worker thread per app**. Server functions, timers, webhooks and the background task all run
there, against **shared data** the gateway owns in SQLite and streams to every open page, the worker and the CLI.
Agents use apps through a `hundredfold app` CLI and a shipped `create-app` skill, never through new tools. The dashboard
gets apps in the rail (icon, panel or full-view tab), on the phone's bottom bar and More screen (all reorderable), in
global search and in the palette, plus Settings › Apps (enable, errors, settings form, webhook addresses and call
history). When apps are complete, the plugin host is removed.

## What already exists (Principle VII)

Lines verified against `origin/main` at `bedd8b392`. `G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`,
`T/` = `packages/hundredfold/template/`.

### The plugin host (carried over, then removed)

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/plugins/runtime.ts:17` | `startPluginRuntime`, started at `G/gateway/server.ts:1306` | replaced by `startAppRuntime` at the same point; removed in phase 9 |
| `G/plugins/discovery.ts:178` | `scanPlugins`: one shared in-flight scan, an inventory row per folder even when broken | **pattern** for `scanApps` (rows for broken apps, one scan at a time) |
| `G/plugins/enablement.ts:18` | `isPluginEnabled`: config lists decide, absence is off, disabled wins | **pattern** for `isAppEnabled` (FR-004) |
| `G/plugins/client-transform.ts:61` | esbuild `transform` of one plugin file, cached on size and mtime | rejected as is (one file, no bundling); its cache-by-stamp idea carries over (`G/plugins/file-stamp.ts`) |
| `G/plugins/backend.ts:148` | `server.js` imported into the gateway with a cache-busting query; old copies leak | rejected: apps run in workers (Decision 8) |
| `G/plugins/watcher-supervisor.ts:26` | restart with backoff, cap 5, 5 s stop timeout (`:18`) | **logic reused** for the background task (FR-034), moved into `G/apps/` |
| `G/plugins/storage.ts:19` | `pluginStorage` over `plugin_kv` | **pattern** for `appStorage` over a new `app_kv`; `plugin_kv` dropped (FR-026) |
| `G/plugins/migrate.ts:7` | `plugin_kv` DDL, run from `G/shared/db.ts:279` | new app tables are created beside it; this one is dropped in phase 9 |
| `G/plugins/event-log.ts:14` | per-plugin event ring (200, memory only) | rejected: shared data replaces it |
| `G/plugins/host/permissions.ts:14` | `PLUGIN_HOST_VERBS` and their in-process implementations in `G/plugins/host/*.ts` | **moved** to `G/apps/host/` as the app host verbs (`sessions.ts:19` spawn stays) |
| `G/gateway/plugins-api.ts:39` | `/api/plugins/` routes, dispatched at `G/gateway/api.ts:5217` | replaced by `/api/apps/` and `/hooks/`; removed in phase 9 |
| `G/gateway/plugins-admin-api.ts:27` | enable, reveal, rescan routes, all operator-only through `G/gateway/control-plane-routes.ts:77` | **pattern** for the code shape only: enable is open to agents (FR-004); the authority per route is research R10 |
| `G/gateway/plugin-events-ws.ts:13` | per-plugin event socket, upgraded at `G/gateway/server.ts:1239` | **pattern** for the shared-data socket at the same upgrade switch (`server.ts:1211`) |
| `G/shared/config-types.ts:262` | `plugins?: { enabled, disabled, settings }` | replaced by `apps?: {...}` and `navigation?: {...}`; `plugins` removed |
| `W/plugins/disk-plugins.ts:150` | `scanDiskPlugins`: fetch inventory, load each enabled plugin at start | rejected: apps load on first open (FR-037) |
| `W/plugins/runtime-loader.ts:52` | import rewrite to the SDK shims, blob `import()` | **reused** for app browser halves (the three specifiers become `@hundredfold/app`, `react`, `react/jsx-runtime`, `W/plugins/sdk/runtime.ts:22`) |
| `W/plugins/sdk/sdk-ui.d.ts:33` | the UI primitives exported to plugins | **re-exported** by `@hundredfold/app` (FR-025) |
| `W/contrib/registry.ts:129` | `contributions` registry, read by the nav at `W/lib/nav.ts:21` | rejected for apps (apps are not contributions); removed in phase 9 when nothing else reads it |
| `W/routes/settings/plugins/page.tsx` | Settings › Plugins | replaced by Settings › Apps |
| `docs/plugins.md`, `examples/plugins/inbox-demo/` | docs and example | replaced by `docs/apps.md` and `examples/apps/meal-prep/` |

### Navigation, tabs and the web shell

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `W/lib/nav.ts:58` | `BASE_NAV_ITEMS`, the fixed rail order; plugin rows appended (`:99`) | replaced by an ordered list from config (FR-028) |
| `W/lib/nav.ts:88` | `navigationFor`: rail items, the phone's four tabs (`:104`), overflow | rewritten around three operator lists: rail, bottom bar, More |
| `W/components/chat/mobile-tab-bar.tsx:46` | phone bottom bar | reads the bottom-bar list, five places with More last (FR-029) |
| `W/routes/more/page.tsx:145` | phone More screen | reads the More list |
| `W/components/pill-nav.tsx:263` | `NavRibbon`, the desktop rail; Calendar as a section row (`:236`) | apps join as section rows when they have a panel |
| `W/components/shell/shell-section.tsx:56` | `activateRailSection`: open or fold a rail item's sidebar | **reused** for app panels (FR-031) |
| `W/routes/chat/layout/pane-tab-dnd.ts:81` | `openTabDragProps`: drag a rail item into the tabs | **reused** for app rail items |
| `W/components/shell/tabs/registry.ts:229` | the shell's tab registry; `app:` prefix for built-in pages (`app:settings`, `app:notes`, `W/components/shell/tabs/app-tabs.ts:92`), rendered by `app-tab-view.tsx` | gains an `apps:<id>` tab kind for an app's full view (FR-030); a separate prefix, so an app folder named `settings` cannot collide |
| `W/components/ui/icon.tsx:94` | `lookupIcon`: names from the app's icon set only | kept as the fallback; app SVGs drawn beside it (FR-027) |
| `W/lib/commands/registry.ts:62` | `useRegisterCommands` | apps' commands registered through it (FR-022) |
| `W/components/global-search/use-global-search.ts:37` | global search, fed by `GET /api/search/global` (`G/gateway/search-api.ts:224`) | the gateway adds app results to that response (FR-021) |

### Sessions, timers and the CLI

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/gateway/spawn-session.ts:318` | `spawnSession`, used by the plugin `sessions.spawn` verb | side sessions (FR-020) start through it with an app provenance |
| `G/sessions/callbacks.ts:120` | `notifyParentSessionAndWait`: a finished turn reports to its parent | gains a branch: a session an app started reports to the app's callback |
| `G/sessions/registry.ts:3180` | `claimSessionDelivery`, durable outbox; delivered by `G/sessions/callbacks.ts:606` | `ctx.sessions.message` delivers through it (FR-019) |
| `G/heartbeats/store.ts:117` | session-owned heartbeats, 60 s floor, swept every 15 s (`G/heartbeats/scheduler.ts:9`) | rejected for app timers; app timers get their own table and an exact `setTimeout` per next due timer |
| `G/heartbeats/delivery.ts:33` | outbox identity `sourceId` + `sourceAttempt` | **pattern** for timer `fireId` (Decision 11) |
| `G/cron/scheduler.ts:40` | wall-clock cron jobs | rejected for app timers |
| `G/sessions/context.ts:929` | sessions' shells get `HUNDREDFOLD_GATEWAY_URL`, the token and `HUNDREDFOLD_SESSION_ID` | the `hundredfold app` CLI reads them (FR-016) |
| `G/mcp/server.ts:45` | `resolveServerToken`: env token, else `<home>/gateway.json` | the CLI resolves its token the same way outside a session |
| `G/gateway/gateway-info.ts:91` | `gatewayBaseUrl` | the CLI's base URL outside a session |
| `packages/hundredfold/bin/hundredfold.ts:241` | the `skills` subcommand group | the `app` group sits beside it |
| `G/shared/env-ref.ts:20` | `resolveEnvVar`: `${VAR}` in config | secret settings (FR-036) |

### Instructions, skills and guards

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `T/CLAUDE.md:35` | root instructions: the owner table of skills, and shipped skills (`:47`) | one line and one table row for apps (FR-042) |
| `T/skills/skill-creator/` | a shipped skill folder | **pattern** for `T/skills/create-app/` |
| `G/mcp/__tests__/tool-manifest-budget.test.ts` | the MCP tool budget | unchanged: this feature adds no tool |
| `G/shared/__tests__/privacy-guard.test.ts` | scans shipped trees for personal data | covers the example app and the skill |
| `oxlint.config.mts:195` | the repo's oxlint config (`plugins: ["typescript"]`) | the app rules are a separate oxlint JS plugin shipped in the package, not part of the repo's lint |

## Technical Context

**Language/Version**: TypeScript on Node 22 or later, as `engines` says (gateway, CLI, workers); React 19 (dashboard).

**Primary Dependencies**: esbuild 0.27 (already a runtime dependency) for bundling both halves; `acorn` (new, runtime,
about 120 KB, no dependencies) to find and split the entry file's exports; `ws` (already) for the shared-data socket;
`typescript` and `oxlint` as **optional** runtime dependencies for `hundredfold app check` (FR-041; research R4); Node
`worker_threads`.

**Storage**: the company SQLite database: new tables `app_kv`, `app_shared`, `app_shared_items`, `app_timers`, `app_webhook_secrets`,
`app_webhook_calls` (see [data-model.md](data-model.md)). `plugin_kv` is dropped in phase 9. Config: `apps:` and
`navigation:` in `config.yaml`.

**Testing**: vitest with the repo's existing patterns; workers tested against real `worker_threads`; the clock injected for
timers (constitution Principle VI); Playwright on a sandbox gateway for the dashboard and the quickstart.

**Target Platform**: the gateway on Linux, macOS and Windows (Windows is a required CI leg); the dashboard in desktop and
phone browsers and the shells.

**Project Type**: web service plus dashboard plus CLI in the existing monorepo.

**Performance Goals**: from the spec: a shared-data change on every open page within 1 s (SC-003); an app edit live
within 2 s (SC-002); timers within 1 s of due (SC-004); app search adds at most 300 ms (SC-006).

**Constraints**: zero new MCP tools and no growth in agents' prompts beyond FR-042's one line (SC-005); the gateway's
main thread never runs app code (FR-035); an idle app costs no worker (FR-037).

**Scale/Scope**: one operator, tens of apps, each with up to 5 MB of shared data, 100 armed timers, 60 webhook calls a
minute.

## Constitution Check

| Principle | Assessment |
|---|---|
| I. Fork does not return upstream | Removes an upstream feature (plugins) outright; allowed. |
| II. Direction | Rung 3: the system closes loops the operator closes by hand. Timers, webhooks and background tasks act with no session and no operator (a timer finishing a step and telling the session; a device's webhook updating state). It stops at rung 3 because apps are the operator's tools; when they run is the operator's or the app's choice, not a capacity decision. Bounded: per-app caps on timers, webhook rate, call time, shared-data size, and a worker per app that can be stopped. Legible: webhook call history, timer list, Settings rows with errors and restart counts. |
| III. Verify the premise | The spec's "What exists today" and the tables above were read on `main`; the dead plugin areas were shown on a sandbox (status bar, Todo detail). |
| IV. Footprint Ladder | Rung 2 (CLI and a Markdown skill) for agents; no MCP tool. The root instructions gain one line (FR-042). |
| V. No speculative infrastructure | Every capability has a consumer in the meal prep example (FR-024). Removed with plugins: home widgets, status bar, Todo detail and chat composer areas, which have none. |
| VI. Tests that can fail for a reason | The split, the worker host, shared-data ops, timer firing (fake clock: due, late, crash mid-call, replace by key), webhook auth and history, nav ordering and the lint rules get behaviour tests. No snapshot tests of compiled output. |
| VII. `file:line` table | Above. Re-verify before tasks are delegated. |
| VIII. Comments stay true | Removing plugins falsifies `docs/plugins.md` and comments that mention plugins; phase 9 removes or rewrites them in the same change. |

Complexity Tracking: two new runtime dependencies (`acorn`; optional `typescript` and `oxlint`). Justified in research R2
and R4.

## Architecture

```
<instance home>/apps/<id>/app.tsx (+ files)
        │  watcher (debounced, ignores node_modules/.git)
        ▼
G/apps/discovery.ts ── inventory rows (ok | error), enable state from config
        │
G/apps/build.ts ── acorn finds the entry's exports ─┬─ browser bundle: esbuild, stubs for server fns,
        │                                           │  no .server files, 3 bare specifiers
        │                                           └─ gateway bundle: esbuild for node, drops UI exports
        ▼
G/apps/worker-host.ts ── one worker_threads Worker per app (lazy; eager if background)
        │    worker: G/apps/worker/entry.ts loads the gateway bundle, serves calls,
        │    holds a live copy of shared data, proxies ctx.* to the main thread by message
        ▼
G/apps/shared-store.ts (SQLite app_shared, versioned ops) ──► /api/apps/<id>/shared socket ──► dashboard, CLI
G/apps/timers.ts (app_timers, next-due setTimeout, fireId)    G/apps/webhooks.ts (/hooks/<id>/<name>/<secret>, history)
G/apps/background.ts (supervisor carried over)                G/apps/sessions.ts (message, side sessions, callbacks)
G/gateway/apps-api.ts (/api/apps/*)                           G/cli/app.ts (hundredfold app ...)

W/apps/ ── describe-driven nav items, lazy loader of the browser bundle, `apps:<id>` tab, panel host, @hundredfold/app SDK
W/routes/settings/apps/ ── list, enable, errors, settings form, webhooks and history
```

Key calls, with the reasoning in [research.md](research.md):

- **R1. Splice the source, bundle, check the output.** acorn parses the entry (after esbuild strips TypeScript and JSX).
  The browser half is the entry with the `server` initializer replaced by stubs and the gateway-only exports cut out, by
  node offsets; the gateway half is the entry with the UI exports cut out. esbuild bundles each with tree shaking;
  `node:` and `.server` imports are external and side-effect free in the browser build, and the **metafile of the
  output** decides: any that reached it fails the load with the import chain. Top-level statements stay in both halves;
  server-only setup belongs in `.server` files (FR-008, lint).
- **R1a. Literal descriptions.** `meta`, `settings`, `skill`, shared handles, `commands` and the `server` members are read
  by acorn and must be literals; help lines come from doc comments, `input` from the original source text.
- **R3. Worker per app.** Calls run concurrently in the app's worker with a 30 s deadline on the main thread. A timeout
  terminates the worker: other calls fail (not retried), a timer caught by it re-fires with its `fireId`, the background
  task restarts without counting a crash, and searches are aborted rather than stopping the worker. Edits overlap old and
  new workers. The `ctx` proxy has 256 requests in flight at most, and the main thread spends at most 4 ms a loop turn on
  them, so one app cannot flood the gateway.
- **R5. Shared data as versioned ops, one row per item.** Each write is an op (`set`, `push`, `update`, `remove`, `move`, `clear`, `mapSet`,
  `mapDelete`) applied in one SQLite transaction that bumps the app's version; the op is broadcast with the version. A
  client that sees a gap reloads the snapshot.
- **R6. Timers.** One `setTimeout` for the earliest armed timer across all apps, re-armed on every change; firing marks
  the row `firing` with a `fireId` before calling and `fired` after, so a crash leaves `firing` rows that boot re-fires
  with the same `fireId`.
- **R7. Navigation lists.** `navigation.sidebar`, `navigation.bottomBar` and `navigation.more` are ordered lists of item
  ids (`chat`, `todos`, ..., `app:<id>`); the dashboard merges them with the items that exist. Settings writes them.

## Phases

Each phase is built by one stream, or by two when it has a gateway half and a web half (5, 6, 7), and each stream's part
of a phase is one pull request into the integration branch `feat/custom-apps` (cut from this spec branch). Phase 1 is two
pull requests, 1a and 1b, so stream C can start on 1a. Phases 1 and 9 and the webhook gate are reviewed at the highest
tier (new architecture; deletion; an unauthenticated route). [tasks.md](tasks.md) has the task lists.

| Phase | What | Depends on | Spec |
|---|---|---|---|
| 1a | **Build**: config, discovery, the split and the literal description (R1, R1a), `app_kv` and the migration file, the `check.ts` stub | none | US2; FR-001–003, 008, 040 |
| 1b | **Run**: worker host (R3), `ctx` with storage and host verbs, the routes and their authority (R10), events (R13), settings and delete data (R12), `hundredfold app list/help/call/check(compile only)/enable/disable/purge` | 1a | US1, US2; FR-004–007, 009, 014, 016, 035, 036 |
| 2 | **Shared data**: store, ops, socket, worker live copy, `useShared`, CLI `state` | 1 | US3; FR-010–013 |
| 3 | **Dashboard host**: `@hundredfold/app` SDK, lazy loader, the full view as an `apps:<id>` tab, panels as rail sections, `AppLink`/`openTab`, app icons, Settings › Apps (list, enable, errors, settings form) | 1 (2 for live data in pages) | US1, US7; FR-025, 027, 030–032, 036, 037 |
| 4 | **Timers and sessions**: `app_timers`, firing, `ctx.sessions.message`, side sessions with presets and callbacks | 1, 2 | US4, US6; FR-017–020 |
| 5 | **Webhooks and background task**: secret addresses, rotation, history, rate and body caps, background supervisor | 1, 2; Settings parts on 3 | FR-033, 034, 038, 039 |
| 6 | **Search and commands** | 1, 3 | US5; FR-021, 022 |
| 7 | **Navigation order**: rail, bottom bar and More lists for every item; Settings editor | 3 for app items; the built-in part can start at once | US7; FR-028, 029 |
| 8 | **Check, skill, docs, example**: type-check and lint in `check` (app oxlint rules), `create-app` skill, root instructions line, `docs/apps.md`, `examples/apps/meal-prep`, the quickstart run end to end | 1–7 | FR-015, 024, 041, 042; SC-001, SC-007 |
| 9 | **Remove plugins**: code, SDK, routes, Settings › Plugins, config section, `plugin_kv` (migration), docs, example; one-time notice | 8 | FR-023, 026 |

The work runs in at most three parallel streams from the start: **A, gateway** (phases 1, 2, 4, the gateway halves of
5 and 6), **B, web** (7, 3, the web halves of 5 and 6) and **C, tooling and docs** (the published SDK types, `check`,
skill, example, docs, the quickstart run, then 9). Streams meet at the contracts, which are fixed; [tasks.md](tasks.md)
has the stream table, file ownership and the points where one stream waits on another.

## Risks

- **The split is the load-bearing trick.** A missed case leaks server code into the page. Phase 1 tests it against
  adversarial files (server code referenced from the page, `.server` reached through two hops, re-exports, default
  export aliases) and the QA brief names it.
- **Worker message overhead** on chatty server functions. Measured in phase 1 on the example; reads stay local.
- **Optional `typescript`/`oxlint`**: an install without them type-checks nothing; `check` says so rather than passing
  silently.
- **Removing plugins is irreversible for anyone who wrote one.** The operator has none; phase 9 drops `plugin_kv` and
  the config section as the operator chose (Q4).
- **Navigation rewrite touches every screen's chrome.** Phase 7 keeps today's order as the default when no lists are set,
  and its QA drives desktop and phone.

## Project Structure

```text
specs/022-custom-apps/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md, tasks.md
├── contracts/developer-api.md, contracts/example-meal-prep.md
└── checklists/requirements.md

packages/hundredfold/src/apps/          new: discovery, build, worker-host, worker/, shared-store, timers, webhooks,
                                        background, sessions, host/ (verbs moved from plugins/host), migrate
packages/hundredfold/src/gateway/apps-api.ts, apps-shared-ws.ts, hooks-api.ts
packages/hundredfold/src/cli/app.ts
packages/hundredfold/app-sdk/           the published types of @hundredfold/app and the oxlint rules for `check`
packages/hundredfold/template/skills/create-app/SKILL.md
packages/web/src/apps/                  new: sdk, loader, panel host, app tab, nav items
packages/web/src/routes/settings/apps/
docs/apps.md, examples/apps/meal-prep/
```
