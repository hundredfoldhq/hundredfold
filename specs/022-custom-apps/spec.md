# Feature Specification: Custom Apps

**Feature Branch**: `spec/custom-apps`

**Created**: 2026-12-21

**Status**: Spec gate passed (operator, 2026-12-21); plan next

**Input**: Let the operator, or an agent working for them, add custom apps that run and appear inside Hundredfold. An app is
one file, close to what models already write (React, plus server functions in the style of `use server`). From that file the
app gets a page, server code, shared live data, a command line and a skill, and it can appear in the sidebar, global search
and the command palette next to the built-in views. Adding apps must not grow the agent's tool list or prompt. The app works
with a tap; the agent is another way in, not the only one. The first version is for one user, so permissions and sandboxing
wait. The first app is a meal prep assistant that runs parallel cooking steps with timers and takes voice commands.

The developer API proposed for this feature is in [contracts/developer-api.md](contracts/developer-api.md). It is a draft for
the gate, not a plan: `/speckit-plan` settles it.

## Terms

- **App**: a folder in the instance's apps directory holding one app file and, optionally, a skill file and assets. Its id is
  the folder name.
- **App file**: the entry file of an app, `app.tsx` (or `.ts`, `.jsx`, `.js`). It may import other files in the app's
  folder; files named `*.server.ts` or `*.server.tsx` run only in the gateway. The entry file's named exports say what the app provides (a page, a panel, server functions,
  shared data, webhooks, a background task, search, commands, a skill).
- **Server function**: a function defined in the app file that runs in the gateway. The app's page, the command line, timers
  and other server functions all call the same definition.
- **Shared data**: a named value, list or map owned by the gateway and scoped to one app. Every open page, server function and
  command-line call sees the same data, and open pages update live when it changes.
- **Rail**: the column of icons at the far left of the desktop workspace (Chat, Todos, Calendar, ...).
- **Panel**: an app's own view in the workspace sidebar, the column beside the rail, where the chat list and the calendar's
  sidebar show today. Optional.
- **Full view**: the app's page, open as a tab in the tab strip, with its own address.
- **Webhook**: an address on the gateway that something outside Hundredfold (a device, another service) calls, handled by
  the app's code.
- **Background task**: app code the gateway keeps running for as long as the app is on.
- **Timer**: a durable instruction held by the gateway to call one of an app's server functions at a stated time.
- **Side session**: an agent session an app starts with a prompt, whose result comes back to the app.
- **Plugin**: the extension system Hundredfold has today (see What exists today). Apps replace it and it is removed
  (Decision 1).

## What exists today

Hundredfold already ships a plugin host that covers about half of this. Apps replace it (Decision 1): the parts that work
carry over into apps, and the rest is removed with it. The last column says which.

| `path:line` | What it is | Used by this feature |
| --- | --- | --- |
| `docs/plugins.md:11` | Plugin anatomy: a folder under the instance home with `plugin.json`, `client.js`, optional `server.js` | Replaced. A folder per app, discovery, the enable policy and hot reload carry over; three files become one; this doc is removed |
| `packages/hundredfold/src/plugins/runtime.ts:17` | `startPluginRuntime`, started from `packages/hundredfold/src/gateway/server.ts:1306` | Replaced by the apps runtime, then removed |
| `packages/hundredfold/src/plugins/client-transform.ts:61` | The gateway already compiles JSX with esbuild when it serves a plugin's page | Carried over, extended to TypeScript and to splitting server code out of the page |
| `packages/hundredfold/src/plugins/storage.ts:19` | `pluginStorage`, a per-plugin key/value store in the company database | Carried over as the app's key/value store; shared data persists beside it |
| `packages/hundredfold/src/plugins/event-log.ts:14` | A per-plugin event stream, 200 events kept in memory, replay by cursor | Removed: shared data replaces it (this stream is lost on restart and holds no state); see FR-012 |
| `packages/hundredfold/src/plugins/watcher-supervisor.ts:26` | Supervised background task per plugin, capped at 5 restarts | Carried over as the app's background task (Q5 answer, FR-034) |
| `packages/hundredfold/src/plugins/enablement.ts:18` | `isPluginEnabled`: only `config.yaml` turns a plugin on; absence is off | Carried over, changed: an agent may enable an app itself (Q1 answer, FR-004) |
| `packages/hundredfold/src/plugins/host/permissions.ts:14` | `PLUGIN_HOST_VERBS`, the typed host verbs (Todos, sessions, notes, connectors, cron, knowledge, notify) | Carried over as the app's host verbs; this feature adds verbs |
| `packages/web/src/plugins/sdk/areas.ts:10` | `AREAS`: routes, sidebar nav, status bar, Todo detail, chat composer, home widgets | The page carries over as the full view and the nav row as the app's rail item. Home widgets, status bar, Todo detail and chat composer are removed (Q5 answer; the status bar and Todo detail slots draw nothing on main today) |
| `packages/web/src/components/shell/shell-section.tsx:10` | Calendar is a rail item with a sidebar of its own (a section) and also a tab with an address (`packages/web/src/components/pill-nav.tsx:236`) | An app with a panel works the same way (FR-031) |
| `packages/web/src/routes/chat/layout/pane-tab-dnd.ts:81` | `openTabDragProps`: dragging a rail item into the tab area opens that item's tab | Dragging an app's rail item opens its full view (FR-031) |
| `docs/plugins.md:284` | A plugin's `server.js` returns a route map of raw handlers under `/api/plugins/<id>/`, behind the gateway's login | Replaced by named webhooks (FR-033, gate question 9) |
| `packages/web/src/lib/nav.ts:58` | The sidebar's items are a fixed list; plugin rows always go last (`nav.ts:99`) | Replaced by an order the operator sets (FR-028) |
| `packages/web/src/lib/nav.ts:104` | The phone's bottom bar is fixed: Chat, Todos, Calendar or Notes, then More; everything else is on the More screen | Apps can be pinned there, overflowing to More (FR-029) |
| `packages/web/src/components/ui/icon.tsx:94` | `lookupIcon`: a plugin's icon can only be a name from the app's own icon set | Apps can also ship their own SVG icon (FR-027) |
| `packages/web/src/components/shell/tabs/registry.ts:229` | The shell's tab registry; built-in pages are `app:<page>` tabs (`app-tabs.ts:92`) | An app's full view opens as its own `apps:<id>` tab kind (FR-030) |
| `packages/web/src/lib/commands/registry.ts:62` | `useRegisterCommands`, the command palette's registry | Apps' commands join it |
| `packages/web/src/components/global-search/use-global-search.ts:37` | Global search | Apps' search results join it |
| `packages/web/src/plugins/sdk/sdk-ui.d.ts:33` | The plugin SDK already exports UI primitives: Button, Card, Input, Dialog, Select, Tabs, Textarea and more | Carried over: `@hundredfold/app` exports them (FR-025) |
| `packages/web/src/plugins/sdk/runtime.ts:22` | The page loader allows exactly three import specifiers: the plugin SDK, `react`, `react/jsx-runtime` | Carried over, with `@hundredfold/app` in place of the plugin SDK (FR-025) |
| `packages/hundredfold/src/plugins/backend.ts:148` | A plugin's `server.js` is imported into the gateway as written, with no compile step | The server half of an app needs compiling for the gateway (Decision 7) |
| `packages/hundredfold/src/heartbeats/store.ts:117` | `armHeartbeat`: durable timers owned by a session, at least 60 seconds apart, at most 5 per session, swept every 15 seconds (`packages/hundredfold/src/heartbeats/scheduler.ts:9`) | Rejected as the app timer: wrong owner, and a 15 second sweep cannot fire within 1 second. Its delivery outbox, which keys each tick so a retry is not doubled (`packages/hundredfold/src/heartbeats/delivery.ts:33`), is the model for timer fire ids (FR-018) |
| `packages/hundredfold/src/cron/scheduler.ts:40` | `startScheduler`: operator-defined cron jobs that start agent prompts on a wall-clock schedule | Rejected as the app timer: jobs are config, not app state, and fire prompts rather than functions |
| `packages/hundredfold/src/sessions/context.ts:929` | Sessions' shells already have `HUNDREDFOLD_SESSION_ID` and the gateway token, and send `X-Hundredfold-Session-Id` on their calls. A shell now holds the session capability too (spec 017, for memory), but the command line does not send it | The command line names its session this way (Decision 9) |
| `packages/hundredfold/bin/hundredfold.ts:241` | The `hundredfold` command line already has subcommands (`skills`, `backup`, ...) | The app command line is one more subcommand |

The plugin docs state the trust posture this feature keeps: a plugin runs with the app's full authority, and the boundaries
are error isolation, not a sandbox (`docs/plugins.md:7`, `docs/plugins.md:321`).

## Decisions

These are the hard calls, made here so the plan does not reopen them. Each can be overruled at the gate.

1. **Apps replace plugins** (operator, 2026-12-21). The plugin host is removed: its gateway and dashboard code,
   `@hundredfold/plugin-sdk`, `/api/plugins/*`, Settings › Plugins, the `plugins:` config section, its docs and its example.
   What works in it is carried into apps rather than rewritten: the enable policy, discovery, hot reload, compiling on
   serve, an error boundary per contribution, the UI primitives and the host verbs. Apps ship first and plugins are removed
   after, so no release has neither. Apps live in `<instance home>/apps/<id>/`. The built-in views (calendar, Todos,
   sessions) do not become apps in this feature; that is a later question once apps exist.
2. **Agents reach apps through the command line and skills, not new tools.** No app adds a tool to any agent. One shared skill
   explains the convention; each app documents itself and is read only when an agent works with it. Adding ten apps adds
   nothing to an agent's prompt or tool list.
3. **The gateway owns shared data.** Pages and the command line are clients. Changes are applied in arrival order, last write
   wins per item. No conflict-free merging (CRDT) in this feature: one person on a few devices does not need it.
4. **Shared data keys are written out.** `shared.list("steps")`, not a key inferred from the variable name. Inference silently
   orphans data on a rename, and can be added later without breaking anything.
5. **Side sessions call back; apps do not wait on them.** A session takes minutes, a page request must not.
6. **Timers belong to the app, live in the gateway, and survive restarts.** They call a server function when due, with no
   agent involved. They are separate from session heartbeats (see the table).
7. **No new build tool, one new parser.** No Vite, no Next.js, no per-app React: every app shares the dashboard's one copy,
   and the gateway keeps compiling on demand with the esbuild it already has, bundling the entry file with the app's other
   files. Splitting the entry file into a page half and a
   gateway half cannot be done with esbuild alone (it has no hook to rewrite code), so the gateway gains one small JavaScript
   parser as a runtime dependency (the plan names it; `acorn`, run on esbuild's plain JavaScript output, is the leading
   candidate). The gateway half is compiled for the gateway as the page half is for the browser, and the gateway resolves
   `@hundredfold/app` itself in both, so an app folder needs no `node_modules`.
8. **One user, full trust, but each app's server code runs on its own thread** (operator, 2026-12-21, borrowed from VS
   Code's extension host). An app's server functions, search, webhooks and background task run in a worker thread of
   their own, not on the gateway's main thread, with full Node access. A runaway loop in agent-written code then freezes
   that app alone, and the gateway can end it (stop the worker) when a call passes its time limit, which it cannot do to
   code on its own thread. Shared data, storage, timers, sessions and host verbs reach the gateway by message; the gateway
   still owns all of them. Reloading an app replaces its worker, which also frees the old code that plugin reloads leak
   today (`docs/plugins.md:346`). Permissions wait until Hundredfold is shared.
9. **Who called is a hint, not a credential.** The session a command-line call names, and the caller kind (page, command
   line, HTTP) a request declares, are taken at the caller's word: the command line sends the session id without the
   capability that would prove it. Apps use them to route replies ("tell the session that started this timer"), never to
   decide what a caller may do. That is acceptable under Decision 8. A shell now holds the capability too (spec 017, for
   memory), so proving the session to an app is possible, and would be a security change for its own spec.
10. **One `hundredfold app` command, not a command line in each app's folder.** The operator's notes put a small command
    line in each app's folder. One subcommand of the `hundredfold` command already on every session's path does the same job
    for every app, and writing files into the watched apps folder would reload the app (`docs/plugins.md:340`).
11. **Timers are at least once.** A gateway that crashes while a timer's function runs cannot know whether its side effects
    happened, so it calls again on start. Each firing carries a fire id that stays the same across retries, so a function can
    make itself safe to repeat. A timer is never silently dropped.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An agent writes an app and it appears (Priority: P1)

The operator asks an agent for a meal prep app. The agent follows the `create-app` skill: it writes `app.tsx` and a
`steps.server.ts` beside it into a new app folder, runs `hundredfold app check` until it is clean, and enables the app. The app appears in Settings,
the agent turns it on to test it, and it shows in the sidebar. Its page lists prep steps; tapping "Start" on a step calls a server
function, which records the start in the gateway, and the page shows it.

**Why this priority**: this is the core promise. Without it nothing else has a place to live.

**Independent Test**: write the example app file into a fresh instance's apps folder, enable it, open its page, press a
button that calls a server function, and see the server's result on the page. Read the page's source as served to the
browser and confirm it does not contain the server function's body.

**Acceptance Scenarios**:

1. **Given** a new folder with one app file and no other files, **When** the gateway scans, **Then** the app appears in
   Settings with its name, off.
2. **Given** the app is turned on, **Then** its rail item appears on desktop and its entry on the phone, and its full view
   opens at its own address.
3. **Given** the page, **When** it calls a server function, **Then** the function runs in the gateway and its return value
   reaches the page; a thrown error reaches the page as an error naming the function, and the gateway keeps running.
4. **Given** the agent saves an edit to the app file, **Then** an open page shows the change within 2 seconds without a full
   reload.
5. **Given** an app file that does not compile, **Then** the app's row in Settings shows the file, line and reason, and the
   rest of Hundredfold is unaffected.
6. **Given** the page needs a button, input, card, dialog or select, **Then** it imports the same primitives the built-in
   views use, and they match the app's theme with no styling by the author.

---

### User Story 2 - An agent operates an app from the command line (Priority: P1)

A session working on meal prep runs the apps command to list apps, reads the meal prep app's help (its skill text and its
functions with their inputs), and adds five steps with one command each. The open page shows the steps appear as they are
added.

**Why this priority**: the operator's thin slice is "one app, one server function, one command, one synced value". Without
this the agent can only build apps, not use them.

**Independent Test**: from a shell inside an agent session, list apps, read one app's help, call a function with arguments,
and get its result as JSON with exit code 0; call it with bad input and get a readable error with a non-zero exit code.

**Acceptance Scenarios**:

1. **Given** an enabled app, **When** an agent asks for its help, **Then** it gets the app's own skill text and every server
   function with its description and inputs.
2. **Given** a server function, **When** it is called from the command line, **Then** it runs the same definition the page
   calls, and the function is told that a command line in session S called it (as a hint, see Decision 9).
3. **Given** a disabled or unknown app, **Then** the command says so and exits non-zero, with the same message for both.
4. **Given** any number of apps installed, **Then** no agent's tool list or system prompt grows.

---

### User Story 3 - Shared data stays live across tabs, devices and the command line (Priority: P1)

The phone in the kitchen and the laptop both have the meal prep page open. A step started on the phone shows as running on
the laptop within a second. An agent adds a step from the command line and both pages show it. The gateway restarts; the
steps and their state are still there.

**Why this priority**: the meal prep app is mostly a list of steps with a status; without live shared data it is a page that
needs refreshing.

**Independent Test**: open the page in two browsers, change an item in one, time its arrival in the other; change it from the
command line; restart the gateway and read it back.

**Acceptance Scenarios**:

1. **Given** two open pages, **When** one changes a list item, **Then** the other shows the change within 1 second and other
   items are untouched.
2. **Given** a server function or command changes shared data, **Then** open pages update with no refresh.
3. **Given** the gateway restarts or the app file is edited, **Then** shared data is unchanged.
4. **Given** two apps both define a list called `steps`, **Then** neither sees the other's.

---

### User Story 4 - Timers fire without an agent and can tell the session (Priority: P2)

"The chicken's in, start the timer." The agent starts the step through the command line. Forty minutes later the gateway
calls the app's "step done" function. The step flips to done on every open page, a notice appears, and the session that
started it gets a message saying so; in voice mode the agent says it aloud.

**Why this priority**: timers are what make meal prep more than a list, and they must not depend on a session staying alive.

**Independent Test**: start a timer due in 5 seconds, stop the gateway before it is due, start it after, and see the function
called once, marked late. Kill the gateway while a timer's function is running, start it, and see the function called again
with the same fire id. Start one from a session and see the message arrive in that session.

**Acceptance Scenarios**:

1. **Given** a timer due at T and a gateway that stays up, **Then** its server function is called once, within 1 second of
   T.
2. **Given** the gateway was down at T, **Then** the function is called once soon after start, and it can tell it is late and
   by how much.
3. **Given** the gateway stopped while the function was running, **Then** it is called again after start with the same fire
   id, and the timer is not dropped.
4. **Given** a timer with a key, **When** another timer is set with the same key, **Then** it replaces the first; a timer can
   be cancelled by key.
5. **Given** the timer was started from a session's command line, **When** it fires, **Then** the app can send that session a
   message; if the session has ended, the app is told and can notify the operator instead.
6. **Given** the app is disabled, **Then** its timers do not fire; on re-enable, overdue ones fire once, marked late.

---

### User Story 5 - Apps join global search and the command palette (Priority: P2)

Typing "curry" in global search shows "Chicken curry, 4 portions, freezer" from the meal prep app beside Todos and sessions.
The palette offers "Meal prep: start next step".

**Why this priority**: it makes apps feel built in rather than bolted on, but the app works without it.

**Independent Test**: install an app that exports search and commands; search for a term it matches and run its command from
the palette; install a second app whose search throws or hangs and see the first app's results and the built-in results
still arrive on time.

**Acceptance Scenarios**:

1. **Given** an app exporting search, **When** the operator searches, **Then** its results appear under the app's name and
   open the app's page at the result.
2. **Given** an app's search is slow or throws, **Then** global search is not delayed by more than 300 ms by it and shows the
   other results.
3. **Given** an app exporting commands, **Then** they appear in the palette, prefixed with the app's name, and run.

---

### User Story 6 - An app asks an agent for help (Priority: P3)

The meal prep page has "Suggest a swap" on an ingredient. Pressing it starts a lean side session with a short prompt. When it
finishes, the app's callback stores the answer and the page shows it.

**Why this priority**: useful, and the host already lets plugins start sessions; this adds the result coming back and lean
presets.

**Independent Test**: start a side session from a server function with the quick preset, see it run with no tools and a
short prompt, and see the callback called with its final answer; start one that fails and see the callback called with the
failure.

**Acceptance Scenarios**:

1. **Given** an app starts a side session with a callback, **When** the session finishes, **Then** the callback runs with
   its final answer, or with its failure.
2. **Given** the quick preset, **Then** the session starts with a small system prompt, no tools and a cheaper, faster
   default model, which the operator can change in config. On an engine whose CLI cannot run without tools, it runs as a
   plain session on that model and the app's row says so (research R11).
3. **Given** the app is disabled before the session finishes, **Then** the callback is not called and the result is logged.

---

### User Story 7 - An app has its own icon and its own place (Priority: P2)

The agent that builds the meal prep app also draws it a small SVG icon, a pan. The pan shows on the app's sidebar row, on its
tab when the app is open as a tab, in Settings, in search results and in the palette. The operator moves Meal prep to just
under Todos in the sidebar, and pins it to the phone's bottom bar. On a phone with no room left, it goes to the More screen
instead of crowding the bar.

**Why this priority**: an app that looks built in and sits where the operator wants it gets used; one with a generic glyph at
the bottom of the list does not.

**Independent Test**: give an app an `icon.svg`, check it appears in every place listed; move the app in Settings and in
`config.yaml` and see the sidebar follow; pin more apps than the bottom bar holds and see the extra ones on the More screen;
give an app an SVG with a script in it and see the icon drawn and the script not run.

**Acceptance Scenarios**:

1. **Given** an app folder with `icon.svg`, **Then** that icon is used wherever the app appears, and follows light and dark
   themes when drawn in `currentColor`.
2. **Given** no icon, or an icon that is invalid or too large, **Then** the app gets a named icon from the app's set or the
   default glyph, and Settings says why its own icon was not used.
3. **Given** the operator drags Meal prep under Todos in Settings, **Then** the sidebar shows it there on every device, and
   `config.yaml` holds the same order; editing `config.yaml` by hand moves it the same way.
4. **Given** the operator pins an app to the bottom bar and the bar has room, **Then** it shows there; **Given** it has no
   room, **Then** the app is on the More screen in pinned order, and nothing on the bar is pushed off.
5. **Given** an app is disabled or removed, **Then** its place is kept in the order, so turning it back on puts it back where
   it was.

---

### Edge Cases

- **Old plugins after the upgrade.** An instance that still has plugin folders or a `plugins:` config section is told
  once that plugins are no longer loaded (FR-026); nothing in them runs.
- **A gateway-only file reached from the page.** Load error naming the import chain (FR-040).
- **Type and lint errors.** Shown, not blocking; only a compile failure stops an app (FR-041).
- **Server code in the page.** The page as served must never contain the body of a server function, `search`, a webhook or
  the background task, nor a `.server` file or a `node:` import; an app whose browser code would still reach one is a load
  error, not a leak. Top-level statements of browser-reachable files are the exception: they run in both halves, so
  gateway-only setup belongs in a `.server` file or inside a gateway export (FR-008; `check` flags it).
- **Input and output must be JSON.** A server function returning something that is not JSON (a function, a cycle) fails at
  the call with a message naming the function.
- **Long-running server function.** Calls are capped (default 30 seconds) and the caller gets a timeout; long work belongs in
  a timer or a side session. A call that never yields (a loop) is ended by stopping the app's worker (FR-035).
- **Hot reload mid-call.** A call already running finishes on the old code; the next call uses the new code.
- **Renamed key.** Data under the old key stays, is visible through the command line, and can be deleted; it is never
  silently moved.
- **Large shared data.** Each app has a stated cap on shared data size; a write past it fails with the cap in the message.
- **App data folder.** App data written to disk lives outside the watched apps directory, so writing it never triggers a
  reload (the loop warned of at `docs/plugins.md:340`).
- **App removed.** Its timers are cancelled and its contributions go; its shared data and storage stay until explicitly
  purged, so removing and restoring a folder loses nothing.
- **Command line outside a session.** It works; the app sees no calling session.
- **A webhook while the app is off.** It answers 404, the same as an unknown app, so a caller cannot tell installed from
  not.
- **A webhook flood.** Calls past a per-app rate (proposed 60 a minute) answer 429; a slow handler is cut off at the same
  30 seconds as a server function.
- **A background task that ignores stop.** The gateway stops waiting after 5 seconds (2 at its own
  shutdown), logs it, and carries on.
- **A hostile or broken icon.** Scripts, event handlers, external links and embedded pages in an SVG neither run nor
  load where it is drawn; one that will not parse, or is over the size cap (proposed 16 KB), is not used.
- **An order naming things that do not exist.** Unknown or removed entries in the sidebar or bottom-bar order are skipped,
  and new apps not in the order go to the end of the sidebar.
- **Many timers.** Each app has a cap on armed timers; arming past it fails with the cap in the message.

## Requirements *(mandatory)*

### Functional Requirements

**The app file and its lifecycle**

- **FR-001**: A folder in the apps directory with one app file and no manifest MUST be discovered as an app, its id the
  folder name, its name and version taken from the file when it states them.
- **FR-002**: The app file MUST accept JSX and TypeScript, and MUST NOT need a build step, install or manifest from its
  author.
- **FR-003**: What an app provides MUST follow from its named exports: page, panel, server functions, shared data, webhooks,
  background task, search, commands, skill. An app that does not export one simply does not have it.
- **FR-004**: A new app MUST start off, so a copied folder never runs by itself, and MUST be enabled or disabled by the
  operator in Settings or by any agent with `hundredfold app enable|disable <id>`, with no approval step. Apps MUST each
  have a row in Settings › Apps whether enabled,
  disabled or broken (with the load error), and MUST hot reload on save, as plugins do today.
- **FR-005**: An app's page MUST be reachable at an address under the app's id that cannot collide with the dashboard's own
  pages or another app's.

**Server functions**

- **FR-006**: Server functions MUST run in the gateway and be callable, by the same definition, from the app's page, the
  command line, the HTTP API, timers, side-session callbacks and other server functions.
- **FR-007**: A server function MUST receive who called it: the page, the command line (with the calling session when there
  is one), a timer, or a callback.
- **FR-008**: The code served to the browser MUST NOT contain the body or server-only imports of anything that runs in the
  gateway: server functions, `search`, `webhooks` and `background` alike (see Edge Cases), and an app whose browser code
  would still reach a `node:` import or a `.server` file MUST fail to load. Internal server functions get no browser stub.
  Top-level statements of the entry file and of files the browser code imports run in both halves; gateway-only setup
  belongs in a `.server` file or inside a gateway export (the docs, the skill and `check`'s lint say so).
- **FR-008a**: A server function marked internal MUST be refused by the call route whatever caller the request claims to
  be; only timers, callbacks and other server functions reach it.
- **FR-009**: A throwing server function MUST fail only that call, with an error naming the app and function; its stack stays
  in the gateway log, as plugin handler errors do today.

**Shared data**

- **FR-010**: Apps MUST be able to declare a shared value, list and map under a written key, scoped to the app.
- **FR-011**: List items MUST carry a short generated id so one item can be changed without rewriting the list.
- **FR-012**: Shared data MUST persist across gateway restarts and app edits, and MUST reach every open page within 1 second
  of a change, whoever made it.
- **FR-013**: The command line MUST be able to read an app's shared data by key.

**Agents**

- **FR-014**: The `hundredfold` command line MUST list apps, show an app's help (its skill and functions with their inputs),
  call a server function with arguments and print the result as JSON, read shared data, and check an app for errors
  without enabling it (FR-041).
- **FR-015**: Hundredfold MUST ship a `create-app` skill, the guide an agent follows to build an app: the folder and file
  layout, the exports, server functions, shared data, timers, webhooks, the panel and full view, settings, the icon, and
  the loop of writing, checking (`hundredfold app check`), enabling and trying it. Using an existing app needs no skill:
  `hundredfold app <id> help` prints that app's own. Hundredfold MUST NOT add any tool to agents for apps.
- **FR-040**: An app MAY span several files in its folder: the entry file imports others by relative path (`.ts`, `.tsx`,
  `.js`, `.jsx`, `.json`). A file named `*.server.ts` or `*.server.tsx` is gateway-only: if anything the browser loads
  imports it, directly or through other files, the app fails to load, naming the chain of imports. Code the browser loads
  may import only `@hundredfold/app`, `react` and `react/jsx-runtime` besides the app's own files; gateway code may also
  import `node:` modules and packages from the app folder's own `node_modules`, if its author installed any. An edit to
  any file of the app reloads it.
- **FR-041**: `hundredfold app check <id or path>` MUST, without enabling the app: compile both halves; type-check every
  file of the app in strict TypeScript against the shipped types of `@hundredfold/app`; and lint it with Hundredfold's own
  app rules, as custom rules on oxlint. It reports each problem with its file, line and rule, prints the app's exports, and
  exits non-zero on any error. A compile failure stops an app loading; type and lint errors do not, but show on its row in
  Settings › Apps, and the `create-app` skill tells agents to get `check` clean. The first rules: shared data keys are
  string literals and unique in the app; `server` is an object of functions taking one input; a timer or callback names a
  function that exists; browser code imports no gateway-only file; app code does not fetch the gateway's API directly
  (server functions and the host verbs are the way); internal functions are not called from browser code.
- **FR-042**: The instructions every agent session gets (the instance's root instructions, shipped as the template
  `CLAUDE.md`) MUST say in one line that apps exist, that `hundredfold app list` shows them and `hundredfold app <id> help`
  explains one, and name the `create-app` skill in its table of skills. Nothing more goes there (constitution Principle IV:
  every line there is paid by every session).
- **FR-016**: Calls from a session's command line MUST carry that session's id to the server function, without the agent
  passing it, using the header sessions already send. The id is a hint for routing replies, not proof (Decision 9).

**Timers and side sessions**

- **FR-017**: Apps MUST be able to set a timer at a time or after a delay, with an optional key that replaces an earlier timer
  of the same key, cancel by key, and list their timers.
- **FR-018**: Timers MUST survive gateway restarts and be delivered at least once: once when the gateway stays up, again
  after a crash that interrupted the function. Each firing carries a fire id that is the same on every retry, and tells the
  function how late it is. A function that throws is not retried; the
  firing is done and the error is logged and shown on the app's row.
- **FR-019**: Apps MUST be able to send a message to a session, and be told when that session no longer exists.
- **FR-020**: Apps MUST be able to start a side session with a preset (quick or full agent) and a callback that receives the
  result or the failure.

**Host hooks**

- **FR-021**: Apps MUST be able to contribute global search results, answered within a stated time budget or dropped for
  that query.
- **FR-022**: Apps MUST be able to contribute command palette entries.
- **FR-023**: Apps MUST NOT have home widgets, status bar chips, Todo detail actions or sections, or chat composer chips;
  those plugin extension points are removed with plugins (Q5 answer).

**Example and docs**

- **FR-024**: The repository MUST ship a meal prep example app that uses every capability above, so each has a consumer
  (constitution Principle V): a full view of the whole session, and a panel listing what is running with
  an "Open full view" link; a shared list of steps, a shared value for the
  cooking session and a shared map of what is in the freezer; server functions to add, start and finish steps; a timer per
  running step that messages the session that started it; search over the freezer and the steps; a "start next step"
  palette command; a "suggest a swap" button that starts a quick side session; command-line calls; a skill; a webhook a network label printer calls when a label is
  printed, which marks the step labelled; and a background task that checks every 30 seconds whether that printer is
  reachable and keeps a shared value saying so. Apps docs
  MUST replace the plugin docs.
- **FR-025**: Apps MUST use the UI primitives the plugin SDK exports today, so they match the built-in views.
  `@hundredfold/app` MUST export them, React and the app helpers (shared data, `useShared`, `internal`, `AppLink`, `openTab`, `useAppPath`), and is the one SDK
  specifier the page loader allows. New primitives are added only when the example app needs one.
- **FR-026**: Once apps ship, the plugin host MUST be removed (Decision 1). An instance that still has plugin folders or a
  `plugins:` section MUST be told once, in the startup log and in Settings, that plugins are no longer loaded and where the
  apps docs are. Their stored data is deleted and the `plugins:` section dropped from `config.yaml` (Q4 answer); the folders on disk
  are left alone, since Hundredfold does not delete files it did not write.

**Icons and placement**

- **FR-027**: An app MAY ship an SVG icon as `icon.svg` in its folder. Nothing in the file may run or load anything
  where it is drawn. Hundredfold MUST cap its size, and draw it wherever the app appears: sidebar, phone
  bottom bar and More screen, tab strip, Settings, search results and the palette. Without a usable SVG, the app's named
  icon (`meta.icon`) or the default glyph is used. The shipped apps skill MUST tell agents to draw one.
- **FR-028**: The operator MUST be able to set the order of every item, built-in and app alike, in three places: the
  desktop rail, the phone's bottom bar and the phone's More screen. Settings and `config.yaml` edit the same setting, and
  it applies on every device (Q7 answer).
- **FR-029**: The phone's bottom bar MUST have five places: More is always last, and the other four are the first four of
  the operator's bottom-bar list (Chat and Todos by default). Anything listed past four, and everything not listed, is on
  the More screen in the More screen's order (Q8 answer).
- **FR-030**: An app's full view MUST open as a tab in the tab strip, with its icon and name, like Todos does (Q6 answer).
- **FR-031**: Pressing an app's rail item MUST open its panel in the sidebar when the app has one, and fold it when it is
  already open, as Calendar does; an app with no panel opens or focuses its full view tab instead. Dragging the rail item
  into the tab area MUST open the full view, as for Calendar and Todos. On the phone, which has no sidebar, the app's entry
  opens the full view, or the panel full screen when the app has no page.
- **FR-032**: The full view MUST have an address (`/apps/<id>` and below), and `@hundredfold/app` MUST give apps a link
  that opens it as a tab (for "Open full view" in a panel) and a function that does the same, with an optional path.

**Webhooks and background tasks**

- **FR-033**: Apps MUST be able to define named webhooks. Each gets a fixed address on the gateway; a call runs the app's
  handler in the gateway with the method, headers, query and body, and the handler's reply (status, headers, body, which
  may be an image or text) goes back to the caller. Handlers MUST have the same access as server functions: shared data,
  storage, timers, sessions and the host verbs. A disabled or unknown app's webhook MUST answer 404. Bodies MUST be capped
  on the bytes received, not on the declared length. A caller proves it may call a webhook by knowing its secret address (Q9 answer, FR-038).
- **FR-034**: Apps MUST be able to define one background task, started when the app is enabled or the gateway starts and
  stopped when it is disabled, edited or the gateway stops, with the same access as server functions. A task that crashes
  MUST be restarted with backoff and left down, visibly in Settings, after 5 restarts, as plugin background tasks are
  today.

**Isolation, settings and loading** (operator, 2026-12-21)

- **FR-035**: Each enabled app's gateway-side code MUST run in its own worker thread (Decision 8). A call, search answer or
  webhook that passes its time limit MUST be ended by stopping that worker; a search answer past its budget is dropped and
  aborted without stopping the worker. Other calls on a stopped worker fail rather than run twice; timers it interrupted
  fire again with the same fire id, and the background task restarts (research R3). The gateway's own work MUST NOT be
  delayed by an app's code, including by an app sending it messages faster than it can answer.
- **FR-036**: An app MAY declare its settings (name, type such as text, number, URL, on/off or secret, label, default).
  Settings › Apps MUST show them as a form, store them under the app in `config.yaml`, and hand them to the app's code.
  A secret setting MAY be written as an environment reference (`${VAR}`), as other secrets in `config.yaml` are
  (`packages/hundredfold/src/shared/env-ref.ts:20`); the form never sends a secret's value back to the browser; values that fail their declared type MUST be refused
  with the reason.
- **FR-037**: An app's page and panel code MUST be fetched by the dashboard only when the app is first opened, not when the
  dashboard starts; its rail icon, name and palette commands MUST still show from the gateway's description of the app
  without loading its code. An app's worker MUST start only when first needed (a call, search, webhook or timer), except
  that an app with a background task starts when enabled.

**Webhook addresses and history** (operator, 2026-12-21)

- **FR-038**: Each webhook MUST have a secret address, `/hooks/<app>/<name>/<secret>`, made by Hundredfold and shown,
  copied and rotated in Settings › Apps and with `hundredfold app <id> webhooks`. No gateway login is needed to call it; a
  wrong secret answers the same 404 as an unknown app. Rotating makes the old address stop working at once.
- **FR-039**: Hundredfold MUST keep a history of each webhook's calls (time, method, headers, query, body, the reply's
  status, how long it took, and any error), viewable in a sub-screen of the app in Settings › Apps and with
  `hundredfold app <id> webhooks --history <name>`. It keeps the last 100 calls per webhook, for 14 days, with bodies cut
  at 64 KB and `Authorization` and `Cookie` headers masked. History survives restarts and is deleted with the app's data.

### Out of scope

- Hardware integrations, such as a network printer. An app can reach one from a server function; that is the app's code,
  not Hundredfold's.
- Extra named pages per app (`pages`): an app has one page in this feature.
- Converting old plugins into apps automatically: the formats differ too much to convert safely.
- A starter-file command (`hundredfold app new`).
- Permissions, sandboxing, installing apps from anywhere but the instance's own folder, and any app store.
- Built-in views rebuilt as apps.
- npm packages in the page (the server side has full Node access already).
- Conflict-free merging of simultaneous edits; key inference from variable names; timers on "until a command finishes" or
  "until a value changes"; a notifications export.

### Key Entities

- **App**: id, name, version, folder, enabled, status and load error, what it exports.
- **Server function**: app, name, description, inputs.
- **Shared item**: app, key, kind (value, list or map), contents, list item ids, updated time.
- **Timer**: app, key, due time, function, payload, the session that set it, fire id, state (armed, firing, fired,
  cancelled, held while disabled).
- **Side session request**: app, preset, prompt, callback function, payload, the session it started, outcome.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An agent given only the shipped apps skill and a one-paragraph request produces a working app with a page, a
  server function, a shared list and a command it can run, that passes `hundredfold app check`, in one session, with no help from the operator beyond
  turning it on.
- **SC-002**: An edit to an app file shows on an open page within 2 seconds, with shared data and running timers intact.
- **SC-003**: A change to shared data shows on every other open page within 1 second.
- **SC-004**: With the gateway up, timers fire within 1 second of their due time, once. Across a gateway restart no timer is
  lost, and a timer whose function was interrupted fires again with the same fire id.
- **SC-005**: Installing any number of apps adds zero tokens to an agent's tool list and system prompt.
- **SC-006**: A slow or broken app delays global search by no more than 300 ms and never breaks a page outside its own slot.
- **SC-007**: The meal prep example runs end to end: add steps from the command line, start one from the phone, see it count
  down on the laptop, and have the session told when it is done.

## Assumptions

- One operator, a few devices. Apps are written by the operator or by agents working for them, on the operator's own
  instance, under the trust posture plugins have today.
- The dashboard stays a single-page app on one shared React, and the gateway keeps esbuild.
- Agent sessions can already run the `hundredfold` command line on the gateway's host; remote session hosts reach apps the way
  they reach the rest of the gateway.
- The example meal prep app is the named consumer of every new capability (constitution Principle V); anything it does not
  use is out of scope. The HTTP API's consumers are the app's page and the `hundredfold app` command, which both call it.
- Each app's worker thread costs memory (roughly 10 to 20 MB for an idle one); FR-037 starts workers only when needed.
  The plan measures it on the example app.

## Questions for the gate

All questions are answered, by the operator on 2026-12-21:

- **Q1. Who turns an app on?** Any agent, or the operator, with no approval: an agent that writes an app enables it to test
  it (FR-004). A new folder still starts off.
- **Q2. Naming and place.** Apps, replacing plugins entirely, in `<instance home>/apps/<id>/` (Decision 1).
- **Q3. How server functions are written.** One exported object, `export const server = { ... }`.
- **Q4. Existing plugins and their data.** Not used; delete their stored data and config section, stop loading them
  (FR-026).
- **Q5. Which plugin extension points apps keep.** Webhooks and a background task, both with shared data (FR-033,
  FR-034). Home widgets are replaced by panels (FR-031). Status bar chips, Todo detail actions and sections and chat
  composer chips are removed (FR-023).
- **Q6. The tab bar.** An app's full view opens as a tab (FR-030); with no panel, pressing the app opens that tab.
- **Q7. Reordering.** Every item, built-in and app, can be reordered on the desktop rail, the phone's bottom bar and the
  phone's More screen (FR-028).
- **Q8. The phone's bottom bar.** Five places, More always last, the other four from the operator's list (FR-029).
- **Q9. Webhook callers.** A secret address per webhook (FR-038), with a viewable history of payloads (FR-039).
- **Q10. Opening the full view.** As read: an item with a sidebar opens it, as Chat does; one without opens the full view
  at once, as the Settings cog does; a panel can carry its own "Open full view" button or link (FR-031, FR-032).
