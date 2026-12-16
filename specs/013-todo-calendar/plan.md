# Implementation Plan: Calendar and Auto-Scheduling for Todos

**Branch**: `spec/todo-calendar` | **Date**: 2026-12-13 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/013-todo-calendar/spec.md`. All seven
clarification questions are answered. Calls made without the operator are listed under
[Calls made in planning](#calls-made-in-planning) and in [research.md](research.md); each
can be reversed.

## Summary

Todos gain scheduling fields (estimate, progress, chunking, fixed time, schedule, deadline
kind, auto-schedule) in side tables, and a per-user calendar is built around them: busy
blocks, time off, per-day overrides, named schedules and work blocks. A deterministic
**placer** in the gateway keeps every calendar valid on each change (repair) and proposes
a full re-plan for a **scheduler run**: an employee-less session (employee optional) on a
confined toolset, started by a new built-in `calendar` cron action about hourly and by
calendar triggers. The run adjusts the proposal under a shipped skill and the user's own
config file; the gateway validates and applies its change set, records it, and can undo
it. Deadline states and warnings are computed by the placer, so they never wait for a
session. Google Calendar syncs two ways by polling: Hundredfold writes to a dedicated
calendar, reads chosen calendars, and links events to Todos. Repeating Todos are a series
that materialises occurrence Todos. Boards become private-capable: every user gets a
private personal board, private-board content is filtered from every read surface for
non-members, never dispatched from a personal board, and any session that receives it is
told so and is marked; the gateway then refuses its writes to shared places. The web app
gets a calendar view in the Hero design now on `main` (phone day view first), opened as a
tab in the one tab system, with no calendar library.

## What already exists (Principle VII)

Lines verified against `origin/main` at `0de6e984f` (after the Hero UI merge). `G/` = `packages/hundredfold/src/`,
`W/` = `packages/web/src/`, `E/` = `packages/gateway-events/src/`, `T/` =
`packages/hundredfold/template/`.

### Todos, dates and storage

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/work-items/migrate.ts:60` | `WORK_ITEMS_TABLE_DDL` (`due_at` :72, `department` :66) | untouched: no column is added |
| `G/work-items/migrate.ts:499` | `REQUIRED_TABLE_SQL`: exact shape of every table, checked at boot | every new table registered here |
| `G/work-items/migrate.ts:539` | `V2_ADDITIVE_TABLES`: additive tables in ship order (the migration mechanism) | every new table appended here |
| `G/work-items/migrate.ts:660` | `verifyCurrentWorkItemSchema`: refuses boot on drift | the reason all new data is side tables |
| `G/work-items/migrate.ts:772` | boot row-soundness checks (`startDateRowsAreSound`) | pattern for each new table's check |
| `G/work-items/migrate.ts:104` | `idx_work_items_due` | used by the calendar range read on deadlines |
| `G/work-items/department-scopes-schema.ts:8` | `department_scopes`: "never a column on departments or work_items" | **template** for `board_privacy` |
| `G/accounts/schema.ts:78` | `todo_people` side table (no foreign key) | **template** for per-Todo and per-person tables |
| `G/accounts/schema.ts:12` | `users` table, no time zone | time zone goes in a side table |
| `G/work-items/start-date.ts:17` | `work_item_start_dates` side table | the precedent for dates outside `work_items` |
| `G/work-items/start-date.ts:97` | `startDateHold`: holds a first start from backlog | unchanged; FR-015 adds "not before" in the placer only |
| `G/gateway/work-item-query.ts:56` | `ISO_DATE_OR_INSTANT`: the API already takes a time of day | reused for every new time field |
| `G/work-items/store.ts:78` | `WorkItem` (`dueAt` :93, `startAt` :95) | gains no fields; scheduling is a separate read |
| `G/work-items/store.ts:152` | `ListWorkItemsFilter` (`since`/`until` on `updated_at`, :188) | rejected for ranges; the calendar has its own range read |
| `G/work-items/store.ts:283` | `appendWorkItemEvent`: single event emitter, taps board hooks (:320) | scheduling edits emit through it |
| `G/work-items/store.ts:879` | date edits write `metadata_edited` with `updatedFields` (:884) | scheduling edits do the same |
| `G/gateway/todo-edit-authority.ts:10` | `TODO_CONTENT_FIELDS`: any session may set dates | scheduling fields join the content class |
| `G/accounts/member-input.ts:52` | `OPERATOR_ONLY_FIELDS` (members cannot set dates) | members may set scheduling fields on boards where they collaborate (call C9) |
| `W/routes/todos/pickers/picker-contents.tsx:274` | picker writes 12:00 UTC due / 00:00 UTC start | replaced by a date-or-time picker |
| `W/routes/todos/board/card.tsx:64` | `formatDue` in the browser's zone | moves to the user's zone |
| `W/lib/todos.ts:263` | `matchesDueFilter` from local midnight | moves to the user's zone |

### Boards, privacy and dispatch

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/work-items/migrate.ts:305` | `departments` registry (slug, prefix) | personal boards are rows here |
| `G/work-items/store.ts:494` | `ensureDepartmentRegistered`: boards are created implicitly | used to create personal boards |
| `G/work-items/departments.ts:33` | `pickFreePrefix`: each board takes a 3-letter prefix | personal boards take one each |
| `G/work-items/department-scope.ts:4` | `DepartmentScope` open/scoped/dedicated: confines employees | rejected as a privacy flag: it does not limit readers |
| `G/work-items/board-of.ts:7` | `boardOfTodo`: a Todo's board is its root's | every privacy check uses it |
| `G/accounts/board-members.ts:4` | `BoardRole` viewer/collaborator/owner | membership of a private board |
| `G/accounts/member-access.ts:78` | `todoAccess`: the one member read rule | **extended** with the private flag |
| `G/accounts/member-serialise.ts:387` | `visibleRelations`: drops relations a member cannot hold | **reused** for operator and employee payloads |
| `G/work-items/store.ts:546` | `workItemWhere`: shared WHERE for list, search, global search (`rootDepartment` :590) | **extended** with a readable-boards clause |
| `G/gateway/api.ts:2451` | `GET /api/work-items`: no reader filter | narrowed for private boards |
| `G/gateway/search-api.ts:155` | Todo search: no reader filter | narrowed |
| `G/search/todo-results.ts:62` | global search Todos | narrowed |
| `G/work-items/relations.ts:199` | `listRelations` returns the other Todo's title | filtered through `visibleRelations` |
| `G/gateway/department-scope/redact.ts:36` | scoped redactor; leaves titles (:29) | rejected for privacy: titles leak |
| `G/gateway/server.ts:834` | operator `company:changed` broadcast, unfiltered | filtered per private board |
| `G/accounts/member-feed.ts:71` | `memberFrameFor`: member socket filter | **extended** |
| `G/board-walk/board.ts:177` | `listOpenTodos`: every open Todo into the walk's prompt | private boards excluded |
| `G/board-walk/board.ts:91` | `noAutoStartReason` (`@operator` skip :93) | personal-board reason added |
| `G/gateway/todo-dispatch.ts:234` | `preSpawnRefusal`: Dispatcher choke point (button, walk, recovery, sweeps) | personal-board refusal added |
| `G/gateway/api.ts:3827` | delegation to an existing Todo: bypasses `preSpawnRefusal` | refusal added |
| `G/gateway/todo-employee-session.ts:209` | `wakeOnTodo` (mention/reply wakes): bypasses the Dispatcher | refusal added |
| `G/board-hooks/dispatcher.ts:46` | `processEvent` (gate point before `fireHook`) | private boards: no hook to non-members |
| `G/gateway/api.ts:1412` | the scope gate for identified (MCP) callers, `handleScopedCaller` | **the private-mark gate goes here** |
| `G/gateway/department-scope/gate.ts:273` | `handleScopedCaller`: table-driven gate | **pattern followed** by the private-mark gate |
| `G/gateway/department-scope/rules.ts:59` | `SCOPED_ROUTES`: write routes classified by kind | reused to classify refused routes |
| `G/gateway/api.ts:2027` | GET session messages: checks existence only | narrowed for marked sessions |
| `G/gateway/api.ts:3620` | GET session transcript | narrowed |
| `G/gateway/search-api.ts:77` | `searchMessagesRoute`: no scoping | narrowed |
| `G/work-items/dispatch-config.ts:308` | `skillsPromptPrefix`: per-Todo instruction prefix | **carries the private-board notice** |
| `G/board-hooks/actions.ts:11` | `runSpawnAction`: skips the per-Todo prefix | adds the notice |
| `G/gateway/api.ts:3125` | Todo comments, any caller | narrowed |
| `G/gateway/api.ts:2624` | `GET /api/work-items/trees`: reads by id, skips `workItemWhere` | narrowed |
| `G/gateway/api.ts:3116` | `GET /api/work-items/:id/tree` | narrowed |
| `G/gateway/api.ts:2038` | `GET /api/sessions/:id`: returns messages unless `messages=0` | narrowed (transcript) |
| `G/gateway/api.ts:2416`, `:2429` | `/api/sessions/:id/children`, `/context` | narrowed |
| `G/gateway/sessions-list-api.ts:59` | session list; a dispatched session's title is its Todo's | narrowed |
| `G/gateway/search-api.ts:240` | `/api/search/sessions` | narrowed |
| `G/gateway/session-file-read.ts:199` | session file reads | narrowed |
| `G/gateway/tool-details-api.ts:18` | a session's tool details | narrowed |
| `G/gateway/subagent-transcript-api.ts:23` | a session's subagent transcripts | narrowed |
| `G/gateway/department-scope/rules.ts:111` | `REFUSED_ROUTES`; with `SCOPED_ROUTES` (:59), the full route inventory | reused by the read inventory test |
| `G/gateway/remote-mcp/rules.ts:29` | remote MCP read allow-list (sessions, children, search) | inherits the narrowing; no separate rule |
| `G/gateway/work-item-department-move-api.ts:190` | move a Todo to another board | **board-change rule** |
| `G/gateway/work-item-reparent-api.ts:147` | reparent; the board is the root's, so this can change board | **board-change rule** |
| `G/gateway/todo-capture-api.ts:211` | capture-landing binds an employee session to a Todo | refused on personal boards (it is dispatch) |
| `G/shared/types.ts:533` | `Session.userId` (SSO only); no requester field | rejected: a session requester is added (data-model) |
| `G/gateway/api.ts:3345` | Todo attachments, any caller | narrowed |

### Scheduler runtime

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/shared/types.ts:687` | `CronAction = "board-walk"` | gains `"calendar"` |
| `G/cron/actions.ts:18` | `CRON_ACTIONS`; `setCronActionHandler` :47 | the calendar handler registers here |
| `G/cron/scheduler.ts:37` | `startScheduler`; one job per action (:42) | one `calendar` job for all users |
| `G/gateway/cron-api.ts:88` | `twinError`: no second job with an action | protects the built-in job |
| `G/cron/runner.ts:116` | a prompt job creates a Todo per fire | rejected: an hourly run would fill the board |
| `G/board-walk/job.ts:49` | `boardWalkJob`: id, `0 * * * *`, action | **pattern followed** by `calendarJob` |
| `G/board-walk/job.ts:380` | `needsJob`: seed once, marker file | **pattern followed** (own marker) |
| `G/board-walk/seed.ts:102` | `seedFile`: template copied with `wx`, never overwritten | **pattern followed** for config files |
| `G/board-walk/settings.ts:288` | `readRules`: re-read each tick, problems hold the tick | **pattern followed** |
| `G/board-walk/walk.ts:436` | `startBoardWalk`: in-memory `inFlight` | rejected alone: the run row is durable |
| `G/board-walk/route-turn.ts:66` | `lockedDownEmployee`: confined toolset | **pattern followed** for the run session |
| `G/board-walk/route-turn.ts:105` | walk requires an employee | rejected: the calendar run's employee is optional |
| `G/board-walk/route-turn.ts:80` | `runnerRefusal`: engine missing or exhausted | reused before each run |
| `G/gateway/spawn-session.ts:289` | `spawnSession`: employee may be null | starts the run session |
| `G/sessions/turn/preflight.ts:75` | budget enforced only when the session has an employee | the run cap is the calendar's own (FR-058) |
| `G/mcp/toolsets.ts:12` | `board-walk` toolset | gains `calendar-run` |
| `G/shared/types.ts:1090` | `HundredfoldToolset` | gains `"calendar-run"` |
| `G/mcp/board-walk-tools.ts:57` | `buildBoardWalkTools`: gateway-checked tools for one system session | **template** for the run tools |
| `G/migrations/sync-template-skills.ts:62` | shipped skills overwritten on boot | the skill ships here; the user's config never does |
| `T/skills/cron-manager/SKILL.md:1` | skill format | followed by `calendar-scheduler` |
| `G/shared/board-hooks-config.ts:8` | `BOARD_HOOK_EVENTS` (8) | gains `todo.scheduling_changed` and calendar events |
| `G/board-hooks/migrate.ts:3` | `board_hook_runs.todo_id NOT NULL` | calendar events log to a sibling table |
| `G/board-hooks/payload.ts:69` | `buildBasePayload(WorkItemEvent)`: Todo-shaped | a calendar payload beside it |
| `G/sessions/operator-notification.ts:26` | `notifyOperatorChannel`: fire-and-forget with `onResult` | sends deadline warnings |
| `G/shared/config-types.ts:44` | `OperatorAlertEvent` | gains `calendar` |
| `G/heartbeats/scheduler.ts:67` | heartbeats wake one owner session | rejected for sync: no user binding, growing context |

### Agent tools and secrets

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/mcp/__tests__/tool-manifest-budget.test.ts:11` | `MAX_MANIFEST_TOKENS = 4760` | default manifest unchanged |
| `G/mcp/__tests__/tool-manifest-budget.test.ts:366` | recorded totals rpc 4356, pi 4760, openai 4502 | pi is at the ceiling: 0 headroom |
| `G/mcp/__tests__/tool-manifest-budget.test.ts:435` | pinned tool count 53 | unchanged with the calendar off |
| `G/mcp/server.ts:120` | `notesEnabled ? buildNoteTools() : []`: the one config-gated group | **pattern followed** for the gated `calendar` tool |
| `G/mcp/work-item-tools.ts:386` | `edit_work_item` schema | rejected for scheduling fields: grows every manifest |
| `G/mcp/note-tools.ts:137` | `create_note` → `POST /api/notes` | refused for marked sessions |
| `G/gateway/department-scope/knowledge-routes.ts:181` | scoped note writes | covered by the pre-route gate |
| `G/gateway/config-payload.ts:12` | `isSensitiveConfigKey`, redacted on GET | the OAuth client secret is redacted |
| `G/shared/protected-home-entries.ts:41` | `secrets/` never readable or attachable | tokens are stored under `secrets/calendar/` |
| `G/shared/child-env.ts:73` | keys withheld from child processes | the OAuth secret is withheld |
| `G/backup/archive.ts:9` | `secrets/` is in backups | stated risk R-e; T080a adds an option to leave `secrets/calendar/` out |
| `G/gateway/remote-mcp/access-jwt.ts:3` | inbound JWT check only | rejected: no outbound OAuth exists to reuse |

### Web

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `W/lib/app-routes.ts:17` | `APP_ROUTES` (before the plugin catch-all :39) | `calendar` route added |
| `W/components/shell/page-routes.tsx:39` | `PAGE_ROUTE_ELEMENTS`, read at `W/main.tsx:104` | entry added |
| `G/gateway/api.ts:1440` | `GET /api/features`: `notesEnabled`, `staleChat` from config | gains `calendarEnabled` (contracts/calendar-api.md, "Feature flag") |
| `W/hooks/use-features.ts:6` | `Features`; error fallback `notesEnabled: false` (:24) | gains `calendarEnabled`, false in the fallback |
| `W/lib/nav.ts:56` | `BASE_NAV_ITEMS`; `navigationFor` :82; phone tab bar (`primaryHrefs` :95, `mobileItems` :96 drawn from the items) | a `/calendar` item when `calendar.enabled` is true, for the phone bar (it takes the slot Notes has and Notes moves to More; Hero handover, spec 014 A6) and the More sheet; the desktop rail does not draw it as a link (next row) |
| `W/components/pill-nav.tsx:191` | `ConsolesRailRow`: a section's rail item is a button calling `shell.pick`, or outside the workspace a link to `/` with `state={{ section }}`; drawn after Chat at :331; the `NavItem` rows at :308 are links to pages | **pattern followed**: `CalendarRailRow` after Consoles, shown when `calendarEnabled`; the `/calendar` item is skipped in the rail's link rows |
| `W/components/pill-nav.tsx:184` | `useSidebarToggle`: the rail's top toggle folds the chat list or the consoles list | folds the Calendar sidebar in the Calendar section |
| `W/routes/chat/use-workspace-section.ts:19` | `useWorkspaceSection`: initial section and `pick`; `toggleWorkspaceSidebar` :46 folds the chat list for any section that is not Consoles | gains the Calendar section and its own fold, like Consoles |
| `W/components/shell/tabs/registry.ts:185` | `todosKind`: `matchPath` for its addresses, `singleton`, `title`, `icon` | **pattern followed** for `calendarKind`: `/calendar` opens or focuses the one calendar tab |
| `W/lib/todos-tab-entry.ts:17` | `TODOS_TAB_HREF`, the `?open=` intent for the Todos tab | **pattern followed** for the calendar tab's open intent (View all, "open in calendar") |
| `W/routes/chat/layout/pane-kind-tab-label.tsx:63` | `kindIcon` | the `calendar` kind's icon |
| `W/routes/chat/layout/tab-kind.ts:31` | `PaneTabKind`; `app` tabs collapse to an icon when inactive (`W/routes/chat/layout/pane-kind-tab-label.tsx:30`) | gains `calendar`, a doc tab kind like `todos`, so the calendar is an ordinary titled tab (call C19) |
| `W/routes/chat/layout/core-tab-ids.ts:11` | `TODOS_TAB_ID`, `TODOS_TAB_TITLE` :14, `isTodosTabId` :20: the Todos board as a singleton doc tab | **pattern followed** for `CALENDAR_TAB_ID` |
| `W/components/shell/tabs/app-tabs.ts:10` | `AppPageId`; `APP_PAGES` :79 | unchanged: the calendar is not an app page |
| `W/components/shell/shell-section.tsx:8` | `CONSOLES_SECTION`; `ShellSection` :17; `lastSidebarSection` :41 | gains `CALENDAR_SECTION`, a third rail section with a sidebar of its own |
| `W/routes/chat/sidebar-column.tsx:25` | picks the consoles list or the chat list by section, both drawn on the same panel since `af4919dc2` | shows the Calendar sidebar in the Calendar section |
| `W/components/ui/dialog.tsx:29` | the one dialog primitive | used for every calendar dialog |
| `W/components/ui/popover.tsx:343` | the shared popover | block detail, quick actions |
| `W/components/ui/menu-root.tsx:87` | the shared menu | block and day menus |
| `W/components/ui/tabs.tsx:142` | the shared tabs | Day / Week, settings sections |
| `W/components/ui/state-line.tsx:19` | the delegation state line: fixed states (`dispatched`, `working`, `waiting`, `replied`, `error`) as text with colour | **pattern followed** for the deadline and sync state lines, not used as is: it cannot carry those states |
| `W/routes/member/member-routes.tsx:24` | members' own route tree | gains `/calendar` |
| `W/routes/todos/board/board-view-switch.tsx:14` | phone Board/List switch | unchanged: the calendar is its own tab (FR-002), so it is not a third board view |
| `W/routes/todos/board/phone-board.ts:11` | `useIsBoardMobile` (700 px) | the calendar's phone breakpoint |
| `W/routes/todos/board/use-board-drag.ts:50` | pointer drag, long-press 300 ms (:16) | **pattern followed** for block drag on desktop |
| `W/routes/todos/board/phone-board.ts:30` | phone drag off (`PHONE_CARD_MOVE = "menu"`) | phone moves blocks with a sheet, not drag |
| `W/routes/globals.css:313` | the Hero token blocks (`:root, [data-theme]`; light :296, dark :304) | calendar uses Hero tokens only (FR-007) |
| `docs/design/hero-theme/mockups/site/hero-plus/cal-side.html` | the Calendar sidebar: today's day view, the lists, View all | **the reference** for the sidebar |
| `docs/design/hero-theme/mockups/site/hero-plus/calendar.html` | the full calendar as an ordinary tab beside the sidebar | **the reference** for the desktop calendar tab |
| `docs/design/hero-theme/mockups/site/hero-plus/m-calendar.html` | the phone daily home (`m-cal-home.html` scrolled to the lists) | **the reference** for the phone calendar |
| `docs/design/hero-theme/mockups/site/hero-plus/settings.html` | Settings with the Calendar section open | **the reference** for calendar settings |
| `docs/design/hero-theme/mockups/site/hero-plus/todo.html` | the Todo rail's Schedule group | **the reference** for scheduling fields |
| `specs/014-hero-ui/spec.md:270` | the Hero spec leaves the calendar screens to this spec | this spec builds them |
| `W/routes/globals.css:169` | spacing tokens | used |
| `W/lib/cron-utils.ts:261` | `tzFormatter`: cached `Intl.DateTimeFormat` per zone | reused for zone display |
| `W/lib/api.ts:616` | allowed list params (no date range) | calendar uses its own endpoint |
| `W/hooks/use-query-invalidation.ts:83` | `company:changed` invalidates `['work-items']` | calendar keys sit under it |
| `W/routes/todos/needs-you-support.ts:6` | `AttentionKind` | gains `deadline` |
| `W/lib/settings.ts:26` | settings in localStorage (per device) | rejected for the time zone |
| `W/routes/settings/page.tsx:70` | `SettingsPage` | gains a Calendar section |
| `W/components/member/account-menu.tsx:15` | members' account screen | gains time zone |

## Technical Context

**Language/Version**: TypeScript on Node 24 (gateway), React 19 (web).

**Primary Dependencies**: existing only. `better-sqlite3` for storage; `@internationalized/date`
(already a web dependency, unused today) for zone arithmetic in the browser; Node `fetch` for
Google's REST API. No Google SDK and no calendar or drag library (research R2, R3).

**Storage**: new side tables in the gateway database (data-model.md); per-user config files
under `calendar/` in the instance home; Google tokens under `secrets/calendar/`.

**Testing**: vitest, with injected clocks and fake Google HTTP; the placer is a pure function
tested on fixtures; Playwright for the web view at 390 px and 1440 px.

**Target Platform**: the gateway host (Linux, macOS, Windows CI); the web app on phone and
desktop browsers and the mobile shell.

**Project Type**: web service plus web app (existing monorepo).

**Performance Goals**: placer repair under 50 ms for 200 auto-scheduled Todos over a 14-day
horizon; a time-off change clears blocks within 1 minute (SC-002); calendar range read
under 150 ms for one week.

**Constraints**: no column on any existing table; default MCP manifest unchanged (0 tokens of
headroom); no public URL; nothing about the operator's instance in the shipped tree.

**Scale/Scope**: up to 100 users per Google OAuth client (research R7); tens of users per
instance in practice.

## Constitution Check

| Principle | Verdict |
|---|---|
| I. No upstream | Pass. Nothing reasons about upstream. |
| II. Direction | **Rung 2** for users' time: the system decides when each Todo is worked on and re-plans without being asked (hourly and on triggers). Rung 1 for the scheduler itself: runs start on a schedule or a condition. It stops short of scheduling agents' capacity (story 10), because the operator ranked personal planning first. Bounded spend: runs per user per day (default 30), a skipped run when nothing changed (FR-053), `runnerRefusal` on exhausted engines, and the instance switch. Auditability: every run and every change is recorded with actor, cost, and what it decided against (FR-057, FR-072). Joins no row of Principle II's table directly; the cron scheduler row is reused. |
| III. Verify the premise | Pass. Every claim about today's tree is in the tables above. |
| IV. Footprint Ladder | Scheduling fields on Todos: rung 3, a config-gated `calendar` tool. The plan had it off unless the instance turns the calendar on; since call C51 it is on unless the instance turns it off, and the default manifest carries it. Scheduler run: a confined toolset like the board walk's, on no other session's belt. Arithmetic in research R4. Rung 1 (extending `edit_work_item`) rejected: it taxes every session even with the calendar off. |
| V. No speculative infrastructure | Each table and config key has a consumer in the spec. Owners are person slots (`@operator`, `user:<id>`) already used by `todo_people`; no owner abstraction is added for story 10. Only Google ships; no provider interface is extracted until a second provider exists (FR-066 asks only that adding one changes no scheduling code, which keeping Google behind `calendar/google/` meets). |
| VI. Tests that can fail | Placer, deadline states, repeat rules, sync conflict rules and the privacy gates are branching logic with injected clocks and red tests (SC-007, SC-009, SC-010). No snapshot tests. |
| VII. `file:line` table | Above, re-verified at `0de6e984f`. |
| VIII. Comments | Comments made false by the change are fixed with it: `CronJob`'s comment on actions ignoring runner fields (`G/shared/types.ts:680`) and the board-hooks doc's "time-based events out of scope". |

No violation needs Complexity Tracking, with one note: the number of new tables (19) is
the size of the feature, not an abstraction.

## Design

### 1. Data (data-model.md)

All new state lives in side tables registered in `REQUIRED_TABLE_SQL` and appended to
`V2_ADDITIVE_TABLES`, each with a frozen-shape test and a row-soundness check. Owners are
person slots: `@operator` (the operator's calendar, call C27) or `user:<id>`. Times are UTC
instants; zones are IANA names; dates without a time are kept with a `date_only` flag in
`todo_time_precision`, so a deadline with no time means "the whole day in the owner's zone".

The existing date-only values are not rewritten. A one-time backfill marks a deadline at
exactly 12:00 or 00:00 UTC, or a start at 00:00 UTC (what the picker and a bare date wrote), as date-only, which keeps
each Todo on the same calendar day (FR-011) and is reversible by deleting the rows.

### 2. The placer (deterministic, in the gateway)

`G/calendar/placer/` is a pure function `place(snapshot, now, mode)`. Input: the owner's
schedules, overrides, busy blocks, external events, buffers, pinned and fixed blocks, and
the schedulable Todos with their remaining minutes. Output: blocks to add, move and remove,
the at-risk list, and deadline states.

- **repair** runs on every relevant change, debounced per owner (2 s), with no session.
  It keeps every valid block where it is, removes blocks that became invalid (time off,
  overlap, closed Todo), and places unplaced remainders in the earliest free slots. This
  clears a day off at once and keeps a session's adjustments stable between runs.
- **replan** is the full proposal a scheduler run starts from: earliest deadline first under
  FR-027 ordering, chunking by minimum chunk on a 5-minute grid, buffers, freeze window,
  hard deadlines allowed outside the schedule. Pins and fixed times are never moved
  (FR-022).
- **Deadline states** (FR-032) are always computed from a replan **dry run** (pure, a few
  milliseconds), never from repair's placement: repair keeps valid blocks in place, so a new
  urgent Todo can land after less urgent work and look like `will_miss` when a re-plan would
  meet its deadline. Warnings (FR-033) follow the dry run's states. A time-based sweep
  re-evaluates them every 5 minutes so "missed" arrives on time.

Greedy placement was chosen over a solver (research R1): it is explainable in the run record,
fast, and the session can improve on it.

### 3. Scheduler runs

- A built-in cron job `calendar` (action `calendar`, `0 * * * *`), seeded **disabled** with
  its own marker; enabled when the first user turns a calendar on (FR-052). The handler
  loops over owners with calendars on.
- Per owner: compute a change fingerprint of the run inputs FR-053 lists (scheduling fields,
  statuses, busy time, external events, config) **plus repair's output**. Time passing is not
  an input: repair handles a block's start passing, and the fingerprint changes only if
  repair changed something. If unchanged, record a skip and start nothing. Then check, in
  order: that the run's cost can be counted (call C37), the user's daily run cap, the user's monthly cost cap, the instance concurrency cap
  (default 2 runs at once; owners beyond it wait their turn within the hour, staggered by a
  stable per-owner offset), and `runnerRefusal`.
- **Lease.** A `calendar_runs` row with status `running` is the lock, enforced by a partial
  unique index on `(owner) WHERE status = 'running'`. Each row has a deadline (default 15
  minutes): past it, the row becomes `failed` (`deadline`) and its session is stopped. A
  session that ends without submitting closes its row as `failed` (`no_submit`). A submit is
  accepted only if the row is `running` and the caller is that row's session; otherwise
  `409 run_closed`. At boot, `running` rows become `interrupted`, so a session resumed after
  a restart cannot apply a late result.
- **Follow-up flag.** A trigger that arrives during a run sets `calendar_owners.run_requested_at`
  (durable). When the run closes, or at boot, a set flag starts one follow-up run after the
  quiet period and is cleared.
- The session is started with `spawnSession`: the employee from the owner's config, none by
  default; engine, model and effort from the config, then the cron job's overrides. The
  operator's `calendar.runs.allowed` list (engines, models and employees users may choose;
  default: the instance defaults only) bounds what a member's config can pick; a value
  outside it is a config problem. Its MCP
  surface is the `calendar-run` toolset only: `calendar_run_context` (the snapshot and the
  placer's replan) and `calendar_run_submit` (the change set and a summary). The prompt is
  the shipped `calendar-scheduler` skill body, the owner's config file, and the run id.
- Submission is validated against the current state (FR-056): each change is checked
  against FR-021 to FR-026; a change to any block whose version changed since the run
  started, by anyone including repair, is rejected; and after the change set, no Todo may
  have more future minutes placed than it has remaining. Rejected changes are recorded one by
  one, the rest apply in one transaction, then repair runs.
- Triggers other than the hour: time off and busy-block changes, day overrides, a sync that
  brought changes, and scheduling edits on auto-scheduled Todos request a run after a quiet
  period of 2 minutes, folded into one (FR-054, FR-055). These triggers are built in, not
  board hooks, so they work with no hook configured.
- Undo: a run's change set is reversible in one step while none of its blocks has been
  changed since; otherwise undo restores what it can and lists what it could not.

### 4. Google sync (two-way, polling)

`G/calendar/google/`: OAuth 2 with PKCE and a paste-back redirect (research R6), REST over
`fetch`, a per-owner sync loop every 15 minutes and before each run, incremental reads with
`syncToken` per calendar, exponential backoff, and the rules of FR-064. Hundredfold's events
carry `extendedProperties.private` with the Hundredfold id and a version, so a read can tell
its own writes from the user's edits. Linked events are patched only in title and time, and only when the user organises the
event, has no other attendees, and owns the calendar it is on (ownership read from the
calendar list, not the event's access role); otherwise the Todo's time is read-only and
follows Google.
Scopes are the smallest set that meets FR-061 to FR-064, confirmed on a test account in
the first sync task (research R7).

### 5. Privacy

- `board_privacy` holds the private flag and, for a personal board, its owner. Personal
  boards are created on first use with `ensureDepartmentRegistered` and a free prefix; they
  cannot be archived, shared by invite, or made not private.
- **Who is a member.** A user with a `board_members` row; an employee whose department is the
  board or who is granted on it (`board_employee_grants`; for a personal board, these grants
  also cover the owner's external-event titles); and a **session acting for a member**. Each
  session gets a requester (`session_requesters`): the signed-in principal for a session a
  person starts in the web app or by voice there; `@operator` for a session opened by a
  connector message or a connector voice call (connectors are the operator's, call C12);
  inherited from the parent for a spawned or delegated session, with the parent's scope; the
  owner for a scheduler run; none for cron and hook sessions. A dispatched session gets the
  Todo's human assignee as requester **scoped to that Todo's board only**: it reads what the
  assignee can read on that board and nothing on their other private boards, personal board
  included. A session is a member of a board if its employee is a member, or its requester
  is and the requester's scope covers the board. Department scope stays the outer limit: a
  requester never widens what a department-scoped employee may read.
- **Reads.** Every route that returns a Todo or something derived from one checks the reader:
  `workItemWhere` gains a readable-boards clause for lists and searches; every
  `/api/work-items/:id/*` route, reads and writes alike, answers 404 to a non-reader (status,
  assign and PATCH replies echo the Todo); trees, relations (`visibleRelations`), feeds
  (`memberFrameFor` and an operator-socket filter); and the session routes in the table
  above for sessions that hold private content. **For identified sessions, default lists
  and searches leave private boards out** unless the request names the board or a Todo on
  it, so a session that merely lists Todos is never marked and marks are deliberate. People
  signed in to the app see every private board they can read in lists, Needs-you and
  search, as today. An inventory test walks the full route list the scope gate already
  keeps (`SCOPED_ROUTES` and `REFUSED_ROUTES` in `G/gateway/department-scope/rules.ts`) and
  fails when a `GET` route that can return a Todo, a session or a run has no reader rule
  (including `/api/auto-dispatch/sessions`, `/api/hooks/runs` and `/api/cron/:id/runs`): the
  read-side twin of the write classification.
- **Board changes.** Moving a Todo to another board, or reparenting it under a root on
  another board, from a private board to one with readers who are not members, needs the
  private board's owner and `confirm`; onto a personal board, only its owner may move it.
  Capture-landing on a personal board is refused (it binds an employee session).
- **Dispatch**: a personal-board refusal at `preSpawnRefusal`, `noAutoStartReason`,
  delegation to an existing Todo, `wakeOnTodo`, capture-landing and hook dispatch; on other
  private boards, dispatch only to member employees. The board walk's digest and tick log
  exclude private boards; board-hook payloads and the hook run log carry no private titles
  for non-member hooks.
- **Instructions** (FR-077): `skillsPromptPrefix`, hook spawns, delegation briefs, and every
  tool result that carries private content (Todo reads, lists that name a private board,
  comments, the calendar tool) start with the private-board notice; the gateway adds it to
  the response, so every tool gets it.
- **Marks and refusals** (FR-078): when the gateway returns private content to an identified
  session that is a member, it records a mark. A gate beside `handleScopedCaller` refuses a
  marked session's note writes, Todo and comment writes on boards with readers who are not
  members, and delegation, spawn or messages to sessions or employees that are not members.
  A delegation or spawn whose new session will carry the same member requester is allowed:
  that is how story 8 works (the operator asks an employee, the employee's session acts for
  the operator). Replies to the requester are always allowed.

### 6. Agent tools

One gated core tool, `calendar`, built unless `calendar.enabled` is `false` (call C51). Unlike notes
(`buildTools` defaults `notesEnabled ?? true`, `G/mcp/server.ts:114`), the calendar option
defaults to **false**, so the existing budget case, which calls `buildTools()` with no
options, is unchanged. The schema is compact: `op` (ten values), `owner`, `from`, `to`,
`todoId`, a free `args` object and `reason`. The argument shapes per op are taught by a
shipped `calendar` skill (rung 2, zero manifest cost) and by the gateway's error replies,
which name the fields an op needs. Measured with js-tiktoken 1.0.21 / o200k_base: **+138
tokens on pi, +132 rpc, +135 openai** (a fully typed schema measured +504 and was rejected).
The tool goes through the same HTTP routes as the web app, so authority, privacy and audit
are enforced once (contracts/mcp-calendar.md). Its `owner` defaults to the session's
requester.

### 7. Web

The calendar follows the Hero design now on `main` (FR-007, FR-007a). The references are
the Hero mock-ups (`docs/design/hero-theme/`, `CONTRACT.md` with v4.1 winning) and
`specs/014-hero-ui/`: `cal-side.html` (the Calendar sidebar), `calendar.html` (the full calendar
tab), `m-calendar.html` and `m-cal-home.html` (the phone daily home), `settings.html` (Calendar section) and `todo.html` (the Todo rail's Schedule group).

- **Sidebar and one tab system.** The rail's Calendar item is a section with a sidebar, like
  Chats and Consoles (`CALENDAR_SECTION`): today's day view, the scheduler line, then the
  at-risk, unscheduled and repeating lists, and View all pinned at the bottom (`cal-side.html`).
  View all, the `/calendar` address and a block's "open in calendar" open or focus the full
  calendar, an ordinary doc tab (`calendar` kind, like `todos`) with a title and close in the
  shared strip, never collapsed to an icon (call C19; `calendar.html`). It never replaces the
  open tab set, and switching section keeps it open. Settings → Calendar is a section of the Settings tab. There is no calendar page
  outside the tab system and no screen that opens as a dialog.
- **Phone.** The tab bar follows the instance switch `calendar.enabled`, read from the same
  runtime feature query as `notesEnabled`, not the viewer's own calendar (call C18; the nav is built
  before any per-user data loads, and one bar per instance is easier to support). With the
  calendar off the bar is unchanged: Chat, Todos, Notes, More, or Chat, Todos, More with
  Notes off. With it on, the bar is Chat, Todos, Calendar, More: Calendar takes the slot
  Notes has, and Notes, when on, moves to the More sheet (Hero handover; spec 014 A6 ties
  this to spec 013). A viewer whose own calendar is off sees the calendar tab's turn-on
  state. The calendar is not a third view in the Board/List switch. The phone view is
  the daily home: the day view with the day switcher, then the at-risk, unscheduled and
  repeating lists, then View all opening the week; block actions and placing an unscheduled
  Todo use the shared sheet and menu, never drag.
- **Shared primitives only.** One dialog (`W/components/ui/dialog.tsx`), the shared popover,
  menu, tabs, switch and select. Block detail is a popover or the side panel as drawn; no
  calendar-only dialog or menu component.
- **Hero tokens only.** No raw colours, no `.glass-*` classes, no blur. Every state (at
  risk, will miss, missed, pinned, suggested estimate, skipped, sync failing) is shown with
  text or an icon as well as colour.
- **What the views carry** is FR-001 to FR-009 and FR-030 to FR-039: the deadline strip,
  now line, work blocks with chunks ("2 of 3") and progress, pinned fixed times, busy blocks
  and meetings, stacked must-do repeats ("×2"), suggested estimates ("~45m"), time off,
  per-day load, at-risk and unscheduled side lists, the scheduler status (last run, next
  run, Run now) and sync status. The mock-ups' "Scheduler proposes N changes · Review /
  Accept" banner is drawn as "Scheduler moved N blocks · Review / Undo", because runs
  apply their validated change set and are undone, not accepted (FR-034, FR-057; call C17).
- **Built in-house** on CSS grid (no calendar library, call C2), desktop drag with the
  `useBoardDrag` pattern, a move sheet on phones, the date-or-time picker, the private-board
  toggle and a `deadline` attention kind.
- **Quality bar for every calendar screen and state**: desktop 1440×900 and phone 390×844,
  light and dark, zero AA contrast failures (4.5:1 text, 3:1 large), nothing clipped, no
  document scroll, touch targets at least 44px on the phone, visible focus. Screenshots of
  each state are compared with the matching mock-up.

## Calls made in planning

Reversible decisions taken without the operator, on the operator's instruction to act on
recommendations. research.md gives the reasoning for each.

| # | Call |
|---|---|
| C1 | Greedy deterministic placer, no solver library (R1). |
| C2 | No calendar, date or drag library; `@internationalized/date` (already a dependency) for zones (R2, R3). |
| C3 | One gated, compact `calendar` MCP tool (rung 3, +138 tokens on pi when on) whose argument shapes live in a shipped skill, plus a confined run toolset; `edit_work_item` untouched (R4). |
| C4 | The run's prompt is built by the gateway from the shipped skill and the user's config; the session has no file tools (R5). |
| C5 | Google OAuth by paste-back redirect with PKCE; per-instance client in production mode (R6, R7). |
| C6 | Built-in run triggers instead of shipped board hooks; hooks gain events for users' own automations (R8). |
| C7 | Existing date-only values are flagged, not rewritten (R9). |
| C8 | A skipped occurrence is closed `cancelled` with a skip outcome recorded by the calendar; it never counts as done (R10). |
| C9 | Board members with the collaborator role may set scheduling fields; they still cannot set start and due dates (R11). |
| C10 | The operator does not see other users' personal boards in the app; the instance owner can still read the data on disk, and the documentation says so (R12). |
| C11 | Personal boards are departments with their own prefix, named after their owner (R12). |
| C12 | Deadline warnings go to the in-app attention list and, for the operator, through `notifyOperatorChannel`; other users get in-app only until per-user connectors exist (R13). |
| C13 | User-voice research folded in as FR-008, FR-009, FR-034 to FR-039, FR-048, FR-069; block-start notifications and the daily plan ship off by default and use the same channels as C12, plus phone notifications in the mobile shell (R14). |
| C14 | Sessions carry a requester; a session acting for a member is a member; default lists leave private boards out unless named (R15). |
| C15 | Run spend: per-user daily and monthly caps, an instance concurrency cap, and an operator allow-list of engines, models and employees for users' configs (R16). |
| C16 | Users may create boards; a board a user creates is private by default (R12). |
| C17 | The calendar follows the Hero design on `main`; the mock-ups' accept-a-proposal banner becomes a moved-blocks banner with Review / Undo, since runs apply and can be undone. |
| C18 | The calendar's place in the rail and phone tab bar follows the instance switch `calendar.enabled`, not each viewer's own calendar; with it off the nav is unchanged, and the calendar is its own tab rather than a third Board/List view. |
| C19 | (Operator, 2026-12-14.) The rail's Calendar item opens a Calendar sidebar with today's day view and the at-risk, unscheduled and repeating lists; View all opens the full calendar as an ordinary doc tab (`calendar` kind, like `todos`), not an `app` page that collapses to an icon. "View all" opens the calendar, not the Todos board. |
| C20 | (Re-analysis, 2026-12-14.) Build on one integration branch, `feat/todo-calendar`, cut from this spec branch. Every stream in tasks.md is its own PR against that branch, reviewed and merged there; the branch takes `main` in regularly; one PR from it to `main` carries the whole release. Each stream gets a reviewable PR without waiting on `main` merges, and `main` never gets half a feature. Most of the feature is behind `calendar.enabled` (default off), but not all of it: the privacy work (B1 to B3: `workItemWhere`, the per-Todo 404 guard, the socket filters, session reads, dispatch refusals), the date-only backfill (T005), offset-less date parsing (T006), the date-or-time picker (T047) and the backup option (T080a) run with the calendar off. B1 to B3's QA regression-tests the existing Todo, search, session and dispatch flows with the calendar off and no private boards, and the release PR to `main` lists every change that is not behind the switch. |
| C21 | (Re-analysis.) The placer's input and output types (`G/calendar/placer/types.ts`, from data-model.md) are written first, inside the first wave, so the pure placer is built beside the foundations instead of after them. Its store adapters come in the next wave. |
| C22 | (Re-analysis.) Large units are split into streams that one developer can finish and one reviewer can hold: B into B1 (read side), B2 (personal boards, dispatch, notices) and B3 (session reads, marks, gate); C into C1 (pure placer) and C2 (tables, routes, repair service); D into D1 (shell and nav), D2 (Todo time fields), D3 (calendar views), D4 (settings and conformance); G into G1 (OAuth and client) and G2 (sync). |
| C23 | (Re-analysis.) Reading another owner's calendar redacts as the contract says: a block whose Todo the viewer cannot read carries no `title` or `todoId`; an external event carries `title` only for its owner and granted employees. This was in the contract with no task; it is now T039a. |
| C24 | (Re-analysis.) Risk R-e's backup option was named but had no task; it is now T080a: the backup settings gain an option to leave `secrets/calendar/` out of the archive (`G/backup/archive.ts:9`), off by default so restores keep working as today, and the docs say what is lost (Google must be reconnected after a restore). |
| C25 | (Task-list review.) "Add to calendar" in the Todo rail's Schedule group (`todo.html`) turns auto-scheduling on for the Todo, with the default estimate marked `default` when it has none, so the next repair places it; it never places a block itself. D2 builds it that way, on A's `/schedule` route. Switching it to "Open in calendar" once the Todo has a block, which opens or focuses the calendar tab on its first block, is D3's (T046a), because blocks are C2's and `/schedule` carries none. |
| C26 | (Foundations review.) A Todo's human assignee may always set its calendar back to their own slot, or clear the stored choice, whatever calendar it is on. Otherwise as before: a move needs permission for the calendar it goes to and the one it leaves. |
| C27 | (Foundations review.) For a signed-in instance owner a calendar request with no `owner` is about `@operator`, where every `@operator` Todo is placed; they can still name their own `user:<id>`, and members are unchanged. A time they type is still read in their own zone (FR-011). |
| C28 | (Foundations review.) The Todo payloads carry `dueDateOnly` and `startDateOnly`, read-only, whether or not the calendar is on, so the date-or-time picker (C20) can tell a whole day from a time. A list reads them in one query. |
| C29 | (Stream B1.) `@operator` is a member of a non-personal private board unless a user who is not an instance owner owns the board AND a user who is not an instance owner made it private. `board_privacy.changed_by` holds `@operator` or `user:<id>`, and a user-created board gives its creator an `owner` grant. (C33 amends who may make a board private.) |
| C30 | (Stream B1.) An instance owner's personal board has `personal_owner = '@operator'`, consistent with C27, so connector sessions can read it. A member's personal board has `personal_owner = 'user:<id>'` plus an `owner` grant. |
| C31 | (Stream B1, departs from R15; narrowed by B2.) A Todo Dispatcher the gateway started for a Todo may read and act on that one Todo, with no board grant and no requester, on every start path (Dispatch, the board walk, re-dispatch); never on a personal board. The tie must be a record the gateway writes when it starts the session (the Dispatcher's minted session key): a link a session makes for itself, and who spawned it, grant nothing. The session it delegates the Todo to reads only as a member of the board, since a private board takes no other (FR-070). Its parent, siblings and sub-tasks and the rest of the board stay hidden. Such a session holds private content, so B2's notice and B3's marks cover it. |
| C32 | (Stream B1.) A remote MCP connector call acts for the account behind the verified email, set on every call: `user:<id>` for a non-owner account (and for any disabled one, which holds nothing), `@operator` for an instance owner or an email with no account. An allow-listed email with no account acts as the operator, so `allowedEmails` is a trust list. |
| C33 | (Stream B2, amends C29.) 1. A member (non-instance-owner) may make private only a board they created: one with a `board_privacy` row from `POST /api/member/boards`, or their personal board. A department the operator shared with them is refused with `403 not_board_creator`, whatever role they hold on it. The instance owner can still make any non-personal board private, and stays a member of it under C29. 2. On a private board where `operatorIsMember` is false, the operator's share routes answer 404: members list, invite, invite revoke, role change and remove. That matches `GET /api/departments/:slug` for a personal board. So the operator can neither see the board nor take it over through the app. 3. Removing or demoting the last owner of a private board is refused with `409 last_owner`, whoever asks. 4. The creator of a board may remove any member or grant from it, an instance owner included, whether it is private or not; `409 last_owner` still applies. |
| C34 | (Stream B3, amends FR-078 for remote MCP connector anchors only.) A connector anchor is one session row per person, so a mark for life would close the connector for anyone who once read their own personal board, and no lasting mark would leave the likeliest leak unenforced. So: 1. Its transcript and messages stay readable only by the private board's members, for good. 2. The write refusals apply in full for 60 minutes from its last private read of that board; each new one restarts the window; after it, writes go through and it hands no mark to what it messages or delegates to. 3. `session_private_marks.last_at` records that read. 4. The refusal says when writing opens again, and names a board only to a caller who may read it. 5. Every other session keeps its marks for life; an anchor is told by the source the gateway gave its row. 6. What the remote client still remembers after the window is bound by instructions only. |
| C35 | (Stream D4.) The settings form changes single settings of the config file in place, through `PATCH /api/calendar/config` and the `yaml` document API that `shared/config-document.ts` already uses, because the file's own parser (`js-yaml`) drops comments when it writes. 1. The result is read back with the file's own parser: unless every setting outside `set` is equal and the Markdown below is the same byte for byte, nothing is written. 2. `set` takes only the settings the contract lists, each checked by that parser; a setting that may be off is turned off with an explicit `null`. 3. While the file has problems that hold runs the form is read-only and points to the file editor, and the route answers 422. 4. Version check and atomic write are the `PUT`'s own code. 5. `GET` also gives the settings in force, each problem's line and the run limits with what is used; what the operator allows goes to the operator only, never to a member or a session. |
| C36 | (Stream F, uses C31's test.) Changing a Todo's scheduling fields changes the calendar it is on, so a session may do it only where it may use that calendar (spec A4: it acts for the owner with their full access, the owner granted its employee, or the calendar is the operator's), else `403 calendar_owner_forbidden`. One exception: a session the gateway started for that one Todo may write that Todo's schedule, whoever's calendar it is on. That is the Todo's Dispatcher, the session that Dispatcher handed the Todo to, or one a person handed it to directly, read from the gateway's own records and only while the session is on the Todo. A link a session makes for itself, or a hand-off by any other session, is no exception, and acting for someone on one board opens none of that board's other Todos. It opens the Todo's scheduling fields only: not the calendar, its blocks or its busy time. The schedule route and the undo of a schedule change share the check (`G/calendar/schedule-access.ts`). Due and start dates set through the normal Todo edit, and a Todo with no calendar owner, are unaffected. |
| C37 | (Stream D5, amends C15.) A scheduler run starts only if its cost can be counted, because the monthly limit does nothing for a run that records none. 1. Its model has a price in `shared/model-pricing.ts` (a free local model's is zero), or its engine reports each turn's cost itself (opencode). A runner with no model of its own is on its engine's configured one. 2. Otherwise the run is held: skip reason `unpriced_model`, and a problem that names the model and says the monthly limit can't be applied to it. The problem is `runsHeld` of `GET /api/calendar/settings` and of `GET /api/calendar/config`, apart from the file's own problems, so the file is not blamed and can still be edited. The operator is told once a day for each user, as with the caps. 3. `calendar.runs.allowUnpricedModels: true` lets such runs start; the daily limit still applies to them. 4. A run stopped early counts what it had spent by then, and one a usage limit paused what its first attempt had (every session's stopped turns are costed now, so runs have no path of their own). A response cut off partway may not be counted, nor is what a later attempt had spent when the limit stopped that too. Nor is a run counted whose priced model Claude turns out to have withdrawn, if the model the gateway retries it on has no price. |
| C38 | (Stream K, amends FR-078 and B3's marks for scheduler runs.) 1. The session of a scheduler run on a member's calendar is read only by that member, in the app, and by the run itself. The instance owner, employees (a session acting for the member included) and other members are refused, whatever boards the run touched, because its prompt holds the member's rules before it has read anything. 2. A run on `@operator`'s calendar keeps the private-board rules, marks included, since employees work on that calendar (A4); no member reads one, in the app or through a remote connector. 3. It is decided from the `calendar_runs` row (`owner`, `session_id`), which the gateway writes in the transaction that creates the session and never deletes, so it holds before the first message or frame, after the run ends, with the calendar off, and once the account is gone. 4. It is asked in `canReadSession` and `hiddenSessionIds`, which every session route, list, search, log, socket and tool goes through; a refused session answers as one that does not exist. 5. Nobody else messages, renames, copies, resets, archives or deletes one, tags it in a comment or makes it a parent, and nobody at all copies one, since a copy would be no run's session. The operator may stop one that is running: the answer, and `gateway.log`, give its ids, employee, engine, cost and times only. The gateway's own deadline stop is untouched. 6. Its title and excerpt name the trigger, never the prompt. An estimate it changes says in the Todo's history only that the scheduler changed it; the reason stays in the run's record. |
| C39 | (Stream H, narrows FR-045, FR-046 and FR-071.) Skipping an occurrence cancels its Todo, so live work is not skipped by machine. 1. To an agent session a skip is refused with 409 when the occurrence is `in_review` (`calendar_occurrence_in_review`); is `executing`, unless it is the Todo the gateway gave that session to work by dispatching or delegating it (`calendar_occurrence_executing`; as in C31, what a session can do for itself grants nothing: starting the Todo, landing a capture on it, or handing it to itself; nor does being woken by a comment); or has an open sub-Todo, at any depth and in any status (`calendar_occurrence_sub_todos`). 2. Deleting a series with `closeOpen` follows the same rule for a session: those stay open and are counted in `left`. 3. The calendar's own skip of a skippable occurrence leaves one open, and overdue, while it is `in_review` or `executing` or has open sub-Todos; once that is over the next sweep skips it. 4. People are unaffected: a person may skip any, except that a Todo with open sub-Todos cannot be closed by anyone, which is why that refusal is everybody's. |
| C40 | (Stream F, amends FR-072.) Changes to a repeating Todo (made, edited, deleted) and skips of its Todos are in the owner's recent changes, but are not undone from there: they have `undoable: false`, and an undo answers `409 calendar_change_not_undoable` saying what to do instead. Undoing one would reopen a cancelled Todo or work out again which periods are owed, and so could create or remove real Todos, which is worse than putting it right by hand. The way back by hand: after an edit, the owner edits the repeating Todo; after a skip, they open the skipped Todo again, and the calendar then neither skips it again nor makes a second one for that period; after a deletion, they make it again, which is also the way back for the open Todos closed with it (the operator can open one of those by itself). A member may do that for a Todo a repeating Todo on their own calendar made, when a skip cancelled it, whether their own, an agent's or the calendar's: the one cancelled Todo a member may open again (`cancelled → backlog`, `G/calendar/series-reopen.ts`). It is told from the mark the calendar leaves on the Todo's status change when it closes one, `skipped` or `closedWithSeries`, so one cancelled by hand (no mark) or closed with its repeating Todo stays closed to them. The role and the member-only tree are still needed, so one the operator has since assigned is the operator's to open. Opening one starts nobody on it, and a session may not. `memberCanReopen` on `GET /api/member/todos/:id` says when, and the app shows Reopen only then. |
| C41 | (Stream I, amends FR-054.) For a calendar that belongs to a member, a board hook's payload says whose calendar it is, which event happened and how many changes there were (`summary`), and nothing of them: `changes` is empty, so no block times, Todo titles, busy times, days off or reasons, whatever board the Todo is on. The operator can't open that calendar, and a hook must not hand over what is on it. The envelope every hook gets (fire id, time, who made the change, chain) stays. The operator's own calendar keeps the full payload, and so does the calendar of an instance owner's account, who is the operator; an account that is gone or no longer an owner is a member's. What was left out before is still left out: a change in the at-risk list that is only about Todos on private boards the hook may not read fires nothing. |
| C42 | (Stream H, amends FR-032.) The warning margin of a repeating Todo's occurrence is dropped only when it would reach back to the start of that occurrence's own period. A daily one's margin covers its whole day, so it would be at risk wherever it was placed. It still warns when the work does not fit before its deadline or is late already, and a longer period keeps its margin. Other Todos are unchanged. (Stream N.) The deadline is stored and shown as the period's last day, and its margin still counts back from the moment the period ends, not from the end of that day as any other whole-day deadline's does. The two differ when the period ends on a day off: a week from Monday is due on Sunday, and work placed on its Friday is still at risk. |
| C43 | (Stream M, narrows FR-015.) A start date begins at its instant when it has a time, and when it is a whole day at 00:00 of that day in the zone of the calendar the Todo is on: the one chosen for it, else its human assignee's, else the operator's; an owner with no zone has the instance's, then the host's. 1. A dispatch armed on the date fires then. It is worked out when needed and never stored, so a new day, zone or calendar moves the dispatch. 2. The hold on starting a Todo lifts at the same instant, armed or not, with the calendar on or off. It used to lift at midnight UTC, so this differs from before by the zone's offset. 3. Arming with a bare date stores a whole day, and with a time clears the whole-day flag; a day or time that has begun starts the Todo now, as does moving an armed Todo to one. The order rule reads both flags, so a dispatch may fall on the day of a whole-day deadline. 4. The backfill of date-only values leaves out a Todo armed when it runs, so a dispatch scheduled before the upgrade fires at the instant its maker was shown; it runs once, so no later boot flags that date. 5. The instant a whole day begins tells what time zone its calendar keeps, so nobody is sent it: payloads, the Todo's history, the hold's refusal and the board walk name the day. How late a dispatch started is said of a time only, since with the event's own time it would give the instant away. 6. The ticker is woken by each write that can bring an instant nearer (the date, its flag, the calendar, the person, their zone, a config reload), not only by its 30-second pass. 7. An occurrence of a repeating Todo that closes (done, cancelled, skipped, or closed with its series) drops the dispatch scheduled on it in the same transaction, and its history says so, so opening it again does not bring the old schedule back. A Todo that does not repeat keeps its schedule, as before: it starts nothing while the Todo is closed. 8. Scheduling, moving or cancelling a dispatch, or starting one early, fires `todo.scheduling_changed` once when it changes the start date or whether that is a whole day, as an edit of the date does, and as made by whoever did it. Scheduling one on the date already set does not, nor does a cancel that keeps the date, the dispatch starting at its time, or an occurrence closing. |
| C44 | (Stream N, amends FR-078 on calendars.) A session that has read a calendar with external events carries its owner's personal board, and must still be able to keep busy time. 1. Busy time needs no title. None is stored as null, never as the word, and reads as "Busy" in the app, the tool, recent changes, quick fixes and the scheduler's input; a title can be given later. 2. Words on a member's calendar (a title, a reason or a schedule's name) are judged as if they went to that member's personal board, because only the member, sessions acting for them and the employees granted on that board open that calendar. The calendar judged is the one the thing written is stored on, not one named beside it. 3. `@operator`'s calendar is read by any employee, so a marked session's words are still refused there, as they are on an instance owner's own calendar, which board hooks are told of as the operator's, whether or not that account is still on. 4. Since such words may now be on it, a session given the words on a member's calendar is marked with that member's personal board, as it is for an event's title, and so is a scheduler run's. The answer to a write counts: it can give words somebody else put there. Words the calendar writes itself (Busy, Time off, the two schedules it starts with, the reasons it records such as "Placed by hand") mark nobody. The placer's reasons say which schedule it used, so one marks only when it holds a name somebody gave a schedule of that calendar, now or before. 5. A refusal says "send the change without it" only where that works. A schedule has to have a name, so that is left to the calendar's owner, and so is making a new one, whose id everyone who reads a Todo planned in it sees. |
| C45 | (Stream M, applies FR-070, FR-073, FR-078, C34 and C38 to work scheduled for later.) 1. A scheduled message or dispatch is judged by the same rules as one made now, when it is scheduled or changed and again when its time comes, since the board, its members and the session's marks may have changed. A dispatch refused then starts nothing, and the Todo's history says why, naming no private board but the Todo's own. 2. A waiting message is its sender's content: whoever may not read the sender's session does not see, change, send or cancel it, though they may read the session it is for. 3. A connector anchor schedules and edits no message while its window is open (C34), because the message would go out after the marks had lapsed, with nothing to mark its reader. 4. Nobody schedules a message to a member's scheduler run. |
| C46 | (Stream N, completes FR-072 for external events.) 1. Ignoring an external event, unlinking one and making one a Todo are recorded under whoever did it, with any reason, and listed for the calendar's owner when that was somebody else. What a sync or a rule does stays `google`'s. 2. Ignoring and unlinking are entity `event` and are undone from the list while the event is still as they left it. An unlinked event is tied to its Todo again only while that Todo is open, on this calendar, and has the title and time the two last agreed on: otherwise the next sync would write what changed here to the event in Google, which no undo should do. 3. A made Todo is its own `todo_schedule` change (`before` null, `after.fromEvent`), listed without undo, since undoing it would remove a real Todo, as in C40: the way back is to unlink the event and close the Todo. 4. A change to an event is listed, and can be undone, only for a reader of that calendar's events who may read the Todo it names; the record holds the event's ids and never its title. 5. A session carrying private content may give a reason with one only where the owner's personal board may take that content, since that board's members are who reads it. |
| C47 | (Stream M, applies FR-070, FR-073, FR-078 and C38 to main's decision prompts, login retry and stop.) 1. A decision is read, answered and withdrawn by whoever may read the Todo it is asked on, or the session whose chat it is asked in; to anyone else it does not exist, on every route, feed and call. 2. A marked session asks only on a Todo it may write to, and not in its own chat when nobody who answers as the operator may open it, because the question would wait for ever. 3. Asking on a private board's Todo marks the session. An asker the board is closed to by the time of the answer counts as gone: the answer goes to the Todo's owner if the board is open to them, and the asker's card says only that it was answered. 4. A scheduler run's turn refused for a signed-out login is not owed and is never restarted: the refusal closed the run, its tools would refuse the turn, and the next run plans from the calendar as it then is. 5. A stopped session the reader may not open is not named on the Limits page, which says only that there are some; the retry restarts it with the rest. 6. Whoever may stop a session but not read it is told its background tasks' ids, kinds and start times, and nothing of what they ran. 7. A connection that goes on streaming one session, a terminal or a voice call, is judged as long as it lasts and not only as it opens, by one shared check (`G/calendar/privacy/session-watch.ts`). When the session closes to its viewer, because it was given private content or because they lost the board, it closes with 4401 and says why: nothing more is sent, a saved screen included, and nothing typed or said is taken. A check that cannot be made counts as closed. A decision a call holds is let go of, unsaid, once its listener may no longer read it. |
| C48 | (Closing, narrows FR-037; amended by C77.) Block-start notifications and the daily plan go in the web app and, for the operator, through the operator's connector. In the mobile shell they show on the page while it is open and are not phone notifications in this release. `docs/calendar.md` says so. |
| C49 | (Stream O, amends FR-078.) A session carrying private content may change a Todo's scheduling fields (`PATCH /api/work-items/:id/schedule`, the tool's `set_todo`) on a board whose readers are not all members, when the body carries no `reason`. Reading a calendar with external events marks the session (C44), and saying how long a Todo takes is what it does next. 1. No other field there carries words: each is a number, a flag, one of a fixed set, a time stored as the instant it is read as, a person's calendar or a schedule that calendar already has, and a marked session can't make a schedule (C44). A value that is refused is kept nowhere: not in the Todo's history, the calendar's record or the log. 2. A reason is refused, with a message to send the change without it, unless the Todo's board may take it. 3. Only the marks rule is lifted: which calendars the session may use (C36), the board's own access and department scope still apply. 4. Only this route: other edits of the Todo, its due and start dates included, comments and new Todos stay refused. |
| C50 | (Stream O, amends FR-057 and FR-072.) An undo of a delete that says it put a block back has put it back where it was, with its work planned once. By then the calendar has usually placed that work again, and repair drops the latest of a Todo's blocks first, so the one put back was often the one to go. 1. What the calendar placed for the same Todo since, or stretched to cover the work, makes way: one in the block's place, then as many as the Todo has too much planned, up to the minutes of the block, in the order they were placed. Those placed before this delete, for another block taken away earlier, come last. One longer than that goes whole, and what is left is placed again. 2. A block never makes way when it is pinned, partly done, at a fixed time, begun, or at a time a person or an employee chose, which a block put back by an undo is. So no undo takes away what another put back, and several deletes of what was planned are undone in any order; but once a block that stood in for a deleted one has itself been deleted and put back, the first is refused, since its work is planned. Nor does one the calendar would not plan again, its Todo being no longer auto-scheduled, except for a block of the same Todo that brings back as much. Another Todo's block in its place goes too if it may, and is placed again. 3. The placer is then asked, in the same transaction, whether it would leave the block there, and the Todo's others that were put there by hand or by an undo. If it would not, or the time has passed since the delete, the undo is refused with `409 calendar_block_no_room` and the reason, and nothing changes. A pinned or partly done block, which the placer never moves, is refused over another block that can't make way, a meeting, busy time or time off. 4. One that was already over when it was deleted goes back as the record it is. 5. The block is as it was and has no mark for this: ordinary planning treats it as any other, and still drops the latest first. 6. Undoing a run follows the same rules, for the blocks it moved as for those it removed. A block that could not stay is left as the run put it, listed under `notRestored` with the reason, and the rest goes back; the preview says the same. 7. On a calendar that is turned off nothing is placed, so the block simply goes back, and only what was placed in its stead goes. 8. Undoing a move made by hand is as it was: the block goes back, and repair may then move it, as it may any other. |
| C51 | (After release, the operator's call; amends the default in T001, C18 and principle IV's row.) The calendar is on unless `calendar.enabled` is `false`. 1. One reader, `calendarOn` (`G/shared/calendar-config.ts`), answers for every route, tool, hook, timer and page. 2. Each person still turns on their own calendar. Until somebody does, nothing is placed and no run starts, so an upgrade alone spends nothing. Turning the first one on, a member's included, starts the hourly job within the limits per person (FR-052). 3. The default manifest gains the `calendar` tool, 55 tools and 5123 tokens on pi (+178), the total its own budget case pins. 4. A feature read that fails still hides the calendar. 5. A session can turn no calendar on or off, since turning one on is the owner's consent to its runs. On a calendar that is not turned on, a session's writes are `409 calendar_not_enabled`, except a Todo's own scheduling fields, and the tool's `read` and `set_todo` say in their reply that the calendar is not turned on. |
| C52 | (Calendar feedback, amends C50.8 and C50.2.) 1. Undoing a move made by hand is refused, as undoing a delete is, when the block would not stay at the time it left: a meeting, busy time, time off or a block that stays put is there, or the time has passed. Nothing changes, and the reason is `409 calendar_block_no_room`. A block of the calendar's own that is in the way makes way, as in C50.2. It had answered that it was done and the calendar then moved the block somewhere else. 2. A block that lightening a day moved was placed by the calendar, though a person asked for it: it is not a time set by hand, so it makes way for a block put back, as any other placed block does, and the undo of the delete is no longer refused for it. 3. The refusal for a block shorter than the Todo's smallest block now names both sizes: the smallest block may have been raised since, and a shorter one can only be the last piece of the work. |
| C53 | (Calendar feedback, amends FR-021, FR-031 and the placer's rules.) 1. In a repair, an unpinned block that has not begun and ends after its Todo's deadline is let go, and the Todo's work is placed again in the earliest free time: where nothing earlier is free it is the same time and nothing changes. A deadline's state is read from a plan made from scratch, so without this a late block stayed while its Todo read as on track. Pinned blocks, begun ones, those inside the freeze window and those that meet the deadline are not moved. 2. A Todo in a planned sprint is not placed, and what a planned sprint's Todo holds is taken off, with the unplaced reason `sprint_not_started`, which is not in the at-risk list. A sub-Todo follows its root's sprint. No sprint, or a running or closed one, is placed as before. Pinned blocks and fixed times are always kept. Work carried into a planned sprint, told by its root's latest `sprint_changed` event having `reason: "carried"`, keeps its blocks and gets no new ones. Starting a sprint, and closing one, ask for a repair of the calendars holding work in it at once. 3. A Todo made from an event holds the event's time as a fixed block, so the read gives the event, which names the Todo, and not that block as well: one item where there were two. Unlinked, both are given. |
| C54 | (Amends C49 and FR-078.) A session carrying private content may change a Todo's due date or start date, on any board it may reach, when the body of `PATCH /api/work-items/:id` is `dueAt`, `startAt` or both, with `expectedVersion` beside them (the `If-Match` header is not part of the body). 1. A date is a time the route parses, or null, and one it cannot parse is refused and kept nowhere, so a date carries no words. Every other field of that edit does, so none may sit beside it: no `reason`, title, body, person, priority, department, `idempotencyKey` (kept as text) or date-only flag (a bare date sets its own). A date that is not a string or null, or a version that is not a number, is refused too. All of these are `403 private_mark`, as before. 2. Only the marks rule is lifted. Which Todos the session may reach and its department scope still decide first: a Todo on a private board it is not on answers as one that is not there, and a session bound to another department is refused as before. 3. A Todo on a board whose readers are not all members is the case this opens; on a board the session may write to, nothing changed. 4. For G9, who is rewriting this line for personal employees: nothing in it depends on whose calendar the Todo is on, since a date has no words. |
| C55 | (Amends FR-070 and FR-073.) Assigning a Todo to an employee moves it to that employee's board (`departmentAfterAssignment`), and delegating does so through it. When that board is private and the caller (the operator, a member, or a session as its reader reads) is not on it, the Todo would leave their sight with no way back for them, so it is refused: `409 private_board_unseen` on `POST /api/delegations` with a `workItemId`, and on `POST /api/work-items/:id/assign`. A delegation with no `workItemId` is refused the same way, since the Todo it makes would be on that board. The message names no board and no member, since the caller may not know it is there. The code is its own, since `private_board_move` is the one a move that may be confirmed answers, and this one cannot be. Only a root's board changes by assigning it: a sub-Todo is on its root's board and is never refused. A Todo already on the private board is FR-070's, unchanged. `POST /api/work-items/:id/department`, a move the operator asks for by name, is not changed. |
| C56 | (Calendar feedback, amends C44.1 to C44.3 and FR-078 on calendars.) A session carrying private content may give words on a calendar that people off its boards read. They are kept apart as **private words**, and shown only to those who may read them. 1. *Which words.* A busy block's title and reason, time off's reason, a day change's reason, and the reason on a write that is the calendar's own: re-plan from now, lighten a day, delete busy time, reset a day. Still refused: a schedule's name and id (C44.5), a reason on a write that belongs to a Todo (its block, its dates or schedule fields, a repeating Todo, skipping an occurrence), which has a board of its own, and an external event's reason (C46.5). 2. *Where.* A new side table, `calendar_private_words`: what the words are on (entity, id, field), the words, and the boards they came from, which are the session's marks when it wrote them. The ordinary row, the change log and every image in it hold null, so each reader that was not changed shows "Busy" or no reason. No existing table changes shape. 3. *Who sees them.* A reader who may read **every** one of those boards, judged live with `Visibility` and never by "is the operator". A board that is no longer private, was deleted, or is a personal board of an account that is gone, closes them for everyone. A session shown them takes those boards' marks and is told so as for an event's title (C44.4); the answer to a write counts. 4. *Who never sees them.* Google, board hooks and their run records, notices, quick fixes, search, and a scheduler run's input and transcript: they read the ordinary row, which holds none. 5. *Replacing.* Whoever writes the field next, a person, an unmarked session or a marked one, replaces the words: a person's own go on the row and the private ones are removed, a marked session's go in as private words. Clearing a field (a `null` reason) clears them, and a private reason leaves the row's reason null, not the one it had. A client may send a whole entry back with only its time changed (an old tab, an agent's update, a day's change), so what it sends back as it was shown changes nothing: for a caller who may read the words, the same words are unchanged, an empty field clears them and any other words replace them; for one who may not, an empty field (null, blank or left out of a day's change) is unchanged, since it cannot clear what it cannot see and a reply shows the same either way, and any other words replace them. Whoever may not read them may still move, edit or delete the block, and the words stay with it. 6. *A new field* (a note on blocked time, a fixed event's title) is one entry in `PRIVATE_FIELDS` in `G/calendar/privacy/words.ts`, and the write passes it as a word; the table, its indexes and every reader above are unchanged. Three things go with it: the field must be in the thing's image (`busyImage`), since Recent changes only puts words back into fields the image has; a note that lives in the row's `reason` column must leave `reason` null when it is private, so `reason` then goes to the change log only and is dropped from `PRIVATE_FIELDS.busy`, or old reasons stay as live words; and a rule that needs a title (a fixed event's) counts a private one, or a time change by someone who sees Busy would be refused and say there is a title. |
| C57 | (Calendar feedback, completes C56 for undo and Recent changes; amends C50 and C46.4.) 1. A change record keeps its words beside it, not in it: the words of each field as they were before and after the change, and the change's own reason. Recent changes gives them to a reader who may read them (C56.3), and to nobody else. 2. Deleting something that has private words takes them off the live row at once and holds them with the change that deleted it, for as long as that change can be undone, which for a delete is until it is. They are removed when it is undone, and with the record if the record is ever removed. 3. Undoing gives the words back as private words, with the boards they came from, whoever undoes it and whatever that person may read. The answer to an undo carries none. The undo is refused as superseded when a field the change's image holds (a busy block's title) has other words than the change left, as for any other field; a reason is a note, which neither an ordinary nor a private one makes a change superseded, and an undo leaves a block's own reason as it is. 4. *Can a reader who sees "Busy" tell that words exist?* No. Nothing in a reply, a record, a count or a refusal says more is kept: it looks like busy time given no title. 5. *What a marked session is told after its write.* The reply shows the words to a caller who may read them, as a read does, which is the writer itself when it may read its own marks, and as busy time to one that may not. |
| C58 | (Calendar feedback, amends FR-070 and FR-073.) On a personal board the person is always the board's owner (`board_privacy.personal_owner`, which never changes), whoever made the Todo and however it got there. 1. *Stored as it always was.* The person is the `todo_people` row, and the agent slot is left alone. For the operator that is a row `@operator` beside whatever the agent slot holds, which is nothing on most Todos there: the same row as an agent-held Todo of the operator's has, with `assignee` empty. A Todo that waits on the operator is still `assignee = '@operator'` with no row, as before, and reads as theirs already. Everything that reads the agent slot (the attention lane, backlog dispatch, quiet-watch, the board walk, the review addressee, the board hooks and calendar runs that follow events) reads `assignee` and so sees nothing change when the person is filled in; the readers of the person are listed in the PR that made this. 2. *Where it is set,* so the calendar's own writers need no change: the create of a Todo (`createWorkItem`, which every route, tool, series occurrence, cron and delegation reaches), a root's move onto the board by an edit, an assignment or the department move (with its whole tree), a reparent (with the subtree), and a closed Todo opened again. A sub-Todo follows its root's board. Closed Todos are left as they were when a tree moves. 3. *A change is refused, with the reason,* on the pen (`422 todo_person_fixed_on_personal_board`), the member route (`409`, same code) and for any other writer of the store (it throws `PersonalBoardPersonError`); an edit that names the owner again is not a change and writes nothing. An edit that moves the Todo off the board and names someone else is judged by the board it lands on. The agent can still be set and cleared: clearing it leaves the owner as the person, where on any other board it hands the Todo back to the operator. 4. *Moved off the board,* a Todo keeps its person, who can then be changed; nothing here moves it back. A personal board's owner cannot change (the privacy row's owner is never rewritten), so no person has to follow one. 5. *Once, on upgrade,* the open Todos already on a personal board are given the owner as their person (`fillPersonalBoardsOnce`, marked in `meta`; calling the fill again on the same Todos changes nothing). It writes the row only: no event, version or time changes, so no hook, calendar run or repair is raised and no Todo is changed that is closed; the one row it removes is a user's left beside an `@operator` assignee. It deletes no Todo and changes no table's shape. 6. *On screen* the person is shown and not chosen on the Todo's page, the phone chip, the board card, the list row and the new-Todo form (which sends no person: naming the operator through the assign route would make the Todo wait on them). |
| C59 | (Calendar feedback.) A Todo is on its root's board, so a root that changes board changes how every Todo below it reads (a personal board's never-dispatched rule, whose person it has) though most of their rows are not written, and the page open on one of them was not told. 1. An edit of a root's department, the department move and an assignment that moves a root each announce every Todo below it with a Todo event (`board-moved`), as a reparent already announced each Todo it moved. 2. A Todo below whose person was filled by the move has its version advanced, so a client holding the old row reads it again. |
| C60 | (After release, G3.) `@operator` is one person, and an instance may have several owner accounts, who are different people, so which account is the operator's is a setting, not a rule. 1. It is one row of `calendar_operator_account` (a new table; none that exists changes shape), with who chose it and when, and is never deleted: no row is never chosen, a row with no account is none on purpose, and a row whose account is no longer an active owner is a choice that lapsed. The calendar reads all three as unset. 2. With exactly one active owner account and no row, it is chosen by itself and stored; a second owner never unsets it, and none chosen by hand is chosen again by itself. With several it is unset until an owner account chooses it in Settings → Calendar. No agent session may. 3. For the chosen account `user:<id>` is `@operator` in the final answer of `scheduleOwnerOf` and of `CALENDAR_OF_TODO_SQL`, which one test holds together over every way a Todo gets its calendar. 4. Its own-name calendar is placed once, then turned off when nothing typed is on it (busy time, days off, changed days, repeats, hand-placed blocks, a Google connection, a time zone set, schedules or the calendar file changed from what turning it on gave; a file is unchanged when it hashes to any template ever shipped); one with something typed stays on, with the switcher, and the setting says why, until it is agreed how typed rows move. A block placed by hand or pinned stays on it, whether or not its Todo is auto-scheduled (which blocks count is decided from the blocks and the calendar their Todo is on, not from the operator's rows), and the operator's calendar counts its time as planned and does not list the Todo as unscheduled; a block placed by hand on the operator's calendar after the choice is that calendar's, and is planned again on an unset. A choice by hand that turns the operator's calendar on does it as the ordinary switch does (its settings file and the hourly job). Nothing turns the operator's calendar on by itself, since turning one on is consent to its runs (C51): with the own-name one planning and the operator's off, a lone owner is not chosen (no row is written, and it is tried again at the next boot or account change); a choice made by a person turns the operator's on and then folds, and the page says so first, in plain words (it is shared, employees can read it, the scheduler may run on it); an unset turns the own-name calendar back on and leaves the operator's on. What is typed is read before the first repair as well as after it. Ending the choice turns the own-name calendar back on only if the choice turned it off; where it was off before, it stays off, and the page says before the press, and while the choice reads as lapsed, that the account's Todos are planned nowhere until its owner turns it on (nothing turns it on for them, C51). While the account is chosen, turning its own-name calendar on directly is refused (`409 calendar_is_operators`) when nothing typed is on it, and allowed when something is, so a kept calendar that was turned off can be got back to; turning it off always works. The setting reads `kept` whenever something typed is on the own-name calendar, on or off, so the switcher stays too; a calendar that was folded has nothing typed and reads `merged`. `chosen_by` is the account's slot, `gateway-token` for the gateway token, or `auto`. The row also holds `confirmed_at`, written by nothing here (C79). Unsetting, replacing or demoting turns back on a calendar the choice turned off. 5. Nothing is deleted and no row changes owner; other owner accounts are untouched. |
| C61 | (After release, G3.) An open calendar already re-reads on a frame for its owner, or for no owner. The report that it did not came from the choice between the two calendars: a change to `@operator`'s is not a change to the calendar under the account's own name. So the fix is the removal in C60, and a frame of kind `account` tells both calendars' readers that the choice moved. A reader that has not yet heard which account is the operator's offers no switcher, rather than one it then takes away. |
| C65 | (Calendar feedback, G5; amends FR-041 and the placer's inputs.) A repeat's Todo is made at most `leadMin` before its day, so a daily repeat showed today and perhaps tomorrow and nothing after. 1. *Previews.* `GET /api/calendar` also returns `previews`: the occurrences to come in the range, as `{ seriesId, date, start, end, title, private }`, sorted by day, time and series. `date` is the period's first day in the owner's zone. `start` and `end` are the fixed time's instants and both null when the repeat has no set time. They are worked out when read from the series and its occurrence rows, never stored, and are not Todos: no number, block, state, drag or Done, and selecting one opens its repeat. 2. *Which days.* The rule is the materialiser's own (`periodStarts`, `owedFrom`, `periodEnd`): a period with no row in `calendar_occurrences`, from today on, whose end has not passed, not after **Ends**, of a repeat that is not paused or deleted and that `seriesProblem` says can make Todos (board archived, no right to add, an assignee that may not hold one: none), on a calendar that is turned on whose owner is active. A skipped period has its row, so it has none. A fixed time whose end has passed has none. 3. *A must-do at its stack limit* makes nothing until some are done, so it shows nothing: its previews take the room it has (`stackLimit` less its open Todos, by their Todos' status, so one just finished leaves room at once), oldest period first, the periods it owes now first, and no more. A skippable repeat has no limit and shows every day. 4. *A fixed time is reserved* within the planning horizon: `PlacerSnapshot.reserved` holds each fixed-time preview's span, `Calendar.reserved` merges them, and the placer starts every workload with them as it would the fixed block the Todo will have. Nothing is placed in them, a movable block already there is let go and placed again with the reason "Overlapped the time a repeating Todo is reserved", and a scheduler run's change is refused there by the same rule (`blockRefusal`), whatever it was told. They create no block, kept or added, and move nothing that is pinned, hand-placed, begun, a fixed time, a meeting, busy time or time off. When the Todo is made its fixed block takes the span the reservation held, so nothing else moves. Days when the clocks change keep the local time, as the Todo's own fixed time does. The day's load (planned and free time) does not count them. The run fingerprint leaves `reserved` out, since it slides on each day and what it moves is in the blocks. 5. *A repeat with no set time reserves nothing* and shows as a line on its day, in an **Any time** row, never under **Due** and never at an hour. 6. *Not shown to anything else.* Previews go to no Google event (`wantedEvents` reads Todos and blocks), hook, notice, Recent changes or count of the day's Todos. 7. *Privacy.* The reply gives a preview with no title and `private: true` to a reader who may not read the repeat's board (`Visibility.canReadBoard`), for the page and the agent tool alike; a session that is given a private title takes the board's mark. A scheduler run is told of no preview. A repeat whose owner lost its board makes nothing, so it has none. 8. *Never in the past, never a bar.* A preview is for a day of today or later in the owner's zone, and a fixed time that has ended today gives none; the past periods a must-do still owes are Todos the next sweep makes, not previews. Two repeats at one time both show, and a reservation never keeps any Todo from its fixed time: the placer settles a fixed block before it looks at what is reserved, so a repeat's own Todo, or a twin's, takes the time in the sweep that makes it. 9. *A person is not held by a reservation.* Placing or dragging a block onto reserved time by hand works as it does over ordinary work (only the scheduler's check refuses it, and the refusal names no repeat). When the repeat's Todo then arrives, today's rule for a fixed time that meets a pinned block holds: the pinned block stays, the Todo has its fixed block at its time, and the overlap is listed in **At risk** as a conflict. |
| C66 | (Calendar feedback, G5; amends FR-032.) The end of a repeat's period is not a deadline somebody set. 1. An occurrence whose due date is still what it was made with (the whole of its period's last day, as a date) is not listed under **Deadlines** on any view, its block does not carry the state "on track", and its Todo's scheduling fields say `dueFromRepeat: true` with no state while it is on track, so the page shows no "Soft" and no "on track". A due date a person changed on the Todo, to another day or to a time, is theirs: listed, with its state and its kind. 2. A state that is not on track (at risk, will miss, missed) is kept on the block and the page, and the Todo is in **At risk** as before: a must-do that stacks up, or does not fit, is still marked. 3. The placer's own rule for an occurrence's margin is unchanged. |
| C67 | (Calendar feedback, G5; completes call 6 of the plan.) Three times a day is three repeats: one rule with several times would change what identifies an occurrence (series and period). The editor offers **Add another time** beside a fixed time: it saves the repeat as it stands, and opens a new editor with the same settings and the time four hours on (at most 22:00) for the person to set, which can be followed by another. Nothing is stored that ties the repeats together. **Repeating** is always in the calendar's sidebar, on its tab, and on the phone's week: with none it says what a repeating Todo is and offers to make the first with the editor the **+** menu opens, and while it loads or fails it does not say there are none. |
| C74 | (After release, G8a.) No monthly cost limit by default. 1. `calendar.runs.monthlyUsdPerUser` unset or `null` is no limit; `0` still stops every run; a set limit works as before, with its limit-reached message. An instance that set one keeps it, and one that never did goes from $10 to none on upgrade, which the docs and the PR say plainly. 2. On the wire `caps.monthlyUsd.limit` is `null` for no limit, never 0, a blank or a full bar: its readers are `gates.ts` `overCap`, `service.ts` `tellOverCap`, `routes.ts` `capsOf`, the web's `Usage`, `LimitControls` and `instanceLimits`, each of which checks for it. 3. Amends C37: with no limit a model with no known price holds nothing, unless the file says `allowUnpricedModels: false` in so many words (`unpricedAllowed`); with a limit set C37 stands, and `true` and `false` mean what they did. 4. Spend stays visible: `GET /api/calendar/config` carries `spend`, each person's cost this month and runs started, with the runs whose cost cannot be told (a finished run whose cost is nothing, on an engine that does not report it and a model with no price) counted beside it. The operator is sent everyone's, a member or a session their own calendar's and nothing else of anyone's (C38, C41). 5. The 30 runs a day limit is left alone, and with no monthly limit it is the only brake on a fault that keeps starting runs (unless the scheduler works as an employee with a budget of its own, which also stops its runs), so the docs say so and the screen says that no monthly limit stops runs and the daily one still does, with today's count. |
| C75 | (After release, G8a.) One list of the calendar's settings, and a switch that turns AI runs off. 1. `shared/calendar-settings.ts` names every setting of a person's file and every instance limit, with its screen label, meaning and what it may be. The tool's reply is built from it; the shipped skill's table, the template, the file's own rules and the screen are each held to it by a test that fails when a setting is added to some and not all (`settings-agree.test.ts`, and the web's `calendar-settings-agree.test.tsx`). 2. `runs.enabled` (missing means true) stops every way a run starts: the hourly job, a change or quick fix that asks for one, a restart's owed run and Run now, which answers `{ skipped: "runs_off" }`. Nothing is read for a run, recorded or spent, and no skip reason is added, because `calendar_runs` has a CHECK on them that an upgraded home would refuse to change. Placement does not ask. `runs.hourly` is unchanged. 3. Which employee runs the scheduler is `employee`, as before, chosen on the screen among `calendar.runs.allowed.employees`, with what to do when that is empty; who is allowed does not change. 4. The calendar tool gains the op `settings` (+2 tokens on every wrapper; the reply's words are the gateway's and the skill's, not the schema's). A setting inside another may be named by its whole name, `runs.enabled`. 5. `template/calendar.md` gains the setting, and its hash is added to `SHIPPED_CALENDAR_FILES` beside the old one (C60). |
| C76 | (After release, G8a.) Who may write settings through a route or the tool (call 12). 1. Whoever may use a calendar may read its settings. 2. Only a session **acting for the calendar's owner**, with their full access, may write them, and only as the form does: `set` on `PATCH /api/calendar/config`, with the version check, the comments and rules kept, and a file with a mistake refused (C35). An employee the owner granted, a session that acts for nobody or on one board only, and a scheduler run, whatever it runs for and whether it is known by its requester or by its key, may not. The file's text (`PUT`) stays a person's, because the scheduler's sessions read its rules as the owner's own words. 3. The instance's limits are written by `PATCH /api/calendar/limits`, into `config.yaml` as the settings screen does, by the operator or a session acting for them, never a member, an employee that acts for nobody or a scheduler run. The route is not open to members. 4. Turning a calendar on (C51) and naming the operator's account (C60) are no setting and no session's. 5. A session that has read private content may not put `effort` in the file, the one setting that is text and not a number, a flag or a name the operator allows (`private-mark-rules.ts`); its limits are numbers and flags. 6. This widens what a session may do: until now every session's write was refused. |
| C77 | (Amends C48. Hook history and phone notices.) 1. **Phone notifications are the phone's own.** In the mobile shell the notices of FR-037 are set on the phone ahead of time and shown with the app in the background. No push service is added, whatever it would cost: no Apple or Google account, key, relay or server-held token; if that is ever wanted it is a new call. 2. **What is set.** The gateway lists, for a person's own calendar, the notices due in the next two days (at most 40): the in-app notice's own title, body and key, and the time it falls due. A session never reads it, and a notice of another's calendar is never given. It carries nothing the in-app notice does not. 3. **When.** Each time the app reads the calendar (it opens, comes back to the front, or a calendar frame arrives) it takes back everything it scheduled and sets the list again. Notices turned off, sign-out, unpairing, switching or removing the gateway, a `401` on the read and the sign-in or pairing screen showing take back everything, and a read begun before any of them sets nothing when it answers (a session number checked before each notice is set); a network error or a `5xx` takes back nothing. While the app is closed it cannot know a session ended elsewhere: its notices stay for two days at most, and `docs/calendar.md` says so. A notice that arrives in the open app is taken off the phone. What the phone shows can be out of date between reads, and `docs/calendar.md` says so. 4. **The phone's permission** is asked for the first time a read finds a notice turned on, never earlier; a refusal leaves the notices in the app and is said once. 5. **The lock screen.** On Android the notification is marked private on a secure lock screen. 6. **The shell** takes the notification plugin (and, on Android, `USE_EXACT_ALARM`, so a notice comes at its minute: Google Play allows it only for alarm and calendar apps, with a declaration, so it is looked at again if the app goes on Play; where exact alarms are not granted the notice still comes, perhaps late, and nothing fails), mobile only, with a capability of its own that grants the local commands listed in `capabilities/phone-notices.json` and nothing of any push registration. A build without it shows notices on the page, as before; one with it, against an older gateway, finds none. 7. **The hook history** is one list: Todo runs and calendar runs in start order (ties: a Todo run first, then in order written), paged by a cursor across both tables, each row saying which kind it is. Of a member's calendar a row shows whose it is, the event and the hook, and a failed action's message is replaced by a fixed sentence, as C41 gives the hook no more than that; a calendar run keeps no payload (only a fingerprint), so there is none to show. No table changes shape. |
| C78 | (Proposed, not built. Amends C27, C29, C30, C32, C33, C41 and C44.) `@operator` is the chosen account alone. Every other owner account is a person like any other for what is personal (boards, calendars, Google, runs, personal employees' chats, the remote connector) and an owner for everything about the company. 1. One function answers "stands for the operator" (every owner, until the choice is confirmed), and `personSlots`, `operatorIsMember`, `boardMemberIdOf`, the connector's requester and `blockerAddressee` ask it. 2. Checks about the company ask for the owner role: writing on every board they read, making a department private, stopping a run, and whose act sets off a board hook. The ones that read the slot today are changed. 3. An owner's request with no `owner` is about the calendar of the person they are. 4. An owner who makes a company department private gets the owner role on it, as do those who had, in the transaction that records the choice; the operator stays on such a board, and is off one another owner created. 5. A chat a person can't read answers as one that isn't there on every route about a session, writes, stopping and bulk delete included, and wherever a request names a chat in its body or in a comment's `~` tag, which is then treated as naming one that doesn't exist. Only a scheduler run can still be stopped, as now (C38). 6. Nothing closes until the choice is confirmed (C79). (personal-department.md, section 1.) |
| C79 | (Proposed, not built.) Choosing the operator's account decides who reads private things, so it is confirmed after a list of what closes, recorded with who chose and when. 1. Only a confirmed choice closes or locks anything: one the gateway made for a lone owner, or made before this shipped, is not confirmed. 2. An owner may first choose only their own account. Once confirmed, only the chosen account (which may hand over) or the gateway's own token changes or unsets it. 3. Other owners can't demote, disable or delete that account or make its reset link, and it can't demote, disable or delete itself before handing over or unsetting. Confirming ends its open reset links. 4. If it stops being an active owner all the same, personal things stay closed, and only the gateway's own token chooses again. 5. Once confirmed, no account means no personal things: a paired browser without one, a connector whose email has none, and an account that can't be looked up. The gateway's own token still stands for the operator, as do messaging connectors. The split is made where a request is identified, not in `personSlots`, whose `@operator` is also the gateway's own work (notices, Google, connectors' chats) and keeps its meaning. `started` and `inherited` requesters for `@operator` dated before the confirmation act for nobody; a later child inherits what its caller acts for as judged then. A message set for later is sent as whoever set it. Cron, hook and board-walk sessions already do. The page names every browser and connector that loses something, and how to keep it, before the button. 6. `hundredfold operator-account recover` on the host gets the chosen account back in, or puts another owner in its place, and each use is recorded and shown. 7. No second owner is made while the only one has neither confirmed nor chosen to share, by accepting an earlier invite either. 8. It is privacy between owners who trust each other: one who uses the host, the database, the configuration or an employee with a shell can get round it, and the page says so. |
| C80 | (Agreed, not built.) Typed rows move from the chosen account's own calendar only by **Bring over**, pressed by that account after a preview. A rule for each table, for the calendar file and for the token file is in personal-department.md, section 2. Words arrive as private words, ids are kept, what would clash is left and listed, and `calendar_runs` never changes owner (C38). |
| C81 | (Agreed, not built. Amends C11, FR-070 and FR-075.) The personal department is the personal board's own department with employees in it, not `scoped` or `dedicated`, which would stop them talking to the others and close the calendar to them. Each person's is closed to everybody else's. An employee is in it when its file names the department **and** `personal_employees` has its row, which only the person's route writes. A file changed outside the app is labelled on the person's board, not locked. The org route changes no personal employee and moves nobody in or out. Each is made new, under a name no session has used. Employees of other departments are no longer lent to a personal board. Those that were keep exactly the rights they have. |
| C82 | (Agreed, not built. Amends FR-073 and R15.) A personal employee reads as its person: the requester of its session is not asked, the answer is read live, and a private board the person is not on does not exist for it. It writes as an employee, so nothing that is a person's to decide is open to it; closing a sub-Todo below its own and skipping a repeat are an employee's. A board member's may do no more than the member may by hand (C93). Its plain lists show its person's personal board and leave other private boards out unless named. |
| C83 | (Agreed, not built. Amends FR-070.) A personal board's Todo starts only that department's employees, directly and not through the Todo Dispatcher, and never by the board walk or auto-start. Assigning a Todo of another board to a personal employee leaves it on its board. One made by delegating to them goes on the personal board only when the caller can read it. |
| C84 | (Agreed, not built. Amends FR-078, C44 and C45 for personal employees only.) The personal board's mark is on each of their sessions from the write that makes it, and decides who reads the chat. It does not hold back messages, delegations, spawns, Todos, comments or decisions, and does not travel: what the employee says in its own words marks nobody, the person's own chats with company employees included. It still refuses every standing place (shared notes and files, skills, labels, sprints, connectors, hooks, cron, configuration) and any move of a Todo or its parent off the personal board. A session started for an employee off the board acts for nobody. Any other private board's mark works as before, and a calendar read shows those boards' Todos as busy time unless asked for by name, so it adds none by accident. For a board member's employee C94 replaces what is free here. |
| C85 | (Agreed, not built.) A personal employee is started, messaged, assigned, tagged and answered by its person, by their personal employees, by the gateway on their behalf, and by sessions with nobody else behind them; and it messages no others. Who is behind a session is everybody who started, dispatched or woke it or wrote in it, its parent's and its senders' included, kept in `session_people` as the account, `@operator` (the gateway's own token and messaging connectors), `unknown` or `nobody`, and resolved when asked; `unknown` is somebody else once a choice is confirmed. The requester can't answer this, since a dispatched session takes it from the Todo. No row means no, and every way of writing into a session records its author. A chat with somebody else behind it no longer acts for the operator on personal things. What somebody wrote earlier and another starts (cron, a hook, a Todo) doesn't have them behind it, so there only instructions hold, and the documentation says so. A board member's employee reaches and is reached by its person and their other employees alone (C94). |
| C86 | (Agreed, not built. Amends C15, C38 and FR-051.) 1. The scheduler runs as the planner, a personal employee made when a calendar is turned on and named in its file; a calendar already on is offered one. 2. A person's own employees need no place in `calendar.runs.allowed.employees`; engines and models do. 3. The exception in C38.2 goes: a run on `@operator`'s calendar is read by the operator alone, past runs too. Who hears its reasons is decided as now, by the calendar and the boards it carried, and a planner's run carries the personal board. The run stays confined to its two tools. |
| C87 | (Agreed, not built.) The account behind an employee's engine pays, and the cost is shown against the person: their runs and their personal employees' chats, with a run counted once. A monthly limit stops runs only, except a board member's, which stops everything (C96). `budgets.employees` caps a personal employee as any other. |
| C88 | (Agreed, not built.) The person adds, changes and removes their own, in the app and never through a session. An owner account may once the operator's account is confirmed, where there are several. A board member may once an owner has allowed it for them (C96). |
| C89 | (Agreed, not built. Amends C43.) A repeating Todo's template may say to start its employee. Each Todo is then armed with the dispatch-for-later that exists, at its set time or as its day begins, has no block and no auto-schedule, and shows as a line on its day. On a personal board the employee must be of that department. On a board member's calendar a series starts only that member's own held employee, judged each time it fires: otherwise the Todo is made and nobody is started, since the member can change the words of a series that somebody else gave an employee (C94). |
| C90 | (Agreed, not built.) Cron and repeating Todos stay separate engines. A cron job with a prompt already makes a Todo on every run, so what it gains is a switch to keep none. The Cron page lists the repeating Todos that start an employee, for those who may read them. No cron job runs as a personal employee, because its prompt and its Todo are the company's to read. |
| C91 | (Proposed, not built.) A session is **held** when the person it belongs to is not an active owner account as it is made, a scheduler run on a member's calendar included (its list is its own two tools). It is written then in `held_sessions` (new), with its list. It stays what it was made, and runs only while its person is what they were then: an owner made a member loses their old chats, and a member made an owner can read and archive theirs in the ordinary list and starts new ones. So no held chat has had a shell in it, and none is let go. An employee whose person is neither an active owner nor an allowed member, or can't be looked up, is not started. |
| C92 | (Proposed, not built.) Held means, on every turn: none of the engine's own tools, browser, other MCP servers, skills, commands, tool search or advisor; a message reaches the model as words, and the engine's own program does nothing else with it; an empty folder, and no user or project settings (Claude Code: no setting sources, with the bypass warning skipped in the session's own settings; opencode: a home and configuration folder of its own, with the usual data folder for its sign-in), so nothing the member may not read is loaded, and the persona goes in the system prompt; the gateway's own machine; Claude Code or opencode, and no stand-in; the message held back until the gateway's server has handed over its tools, and refused if it doesn't. No terminal view, attachments or copy. Every turn is checked before anything can run: on Claude Code each request that carries the gateway's mark must list exactly the session's tools, an empty list being a missing one, and any other must list none; on opencode the agent's permissions and then the session's own are read back as one list before each message, and after the last deny of everything only the listed tools may be allowed, by exact name; otherwise the turn is refused and the chat closed, or tried again if the engine was only slow: the gateway's tools missing, or no agent yet. The version is read as each process starts, and only one that has passed runs a turn. The gateway tries it when an owner first allows a member or a member's calendar is turned on, when the version is new and when the hold itself changes: it goes through a list of attempts on the real engine and judges by what the engine did, with its own tool working as the control. |
| C93 | (Proposed, not built.) A held session does what is on a list: reading and writing Todos, its person's calendar, and chats and delegation inside its department, each operation with its route and author in the table in personal-department.md. Nothing that takes a path. The gateway holds it to the list from its own record of the session on each request, by a router of its own that answers the tools' usual paths and never the general one. It is a caller of its own kind: it reads by the member's rules and through their serialiser, writes as the employee for its person, and calls no member's route. A write of its counts as the member's wherever the gateway decides whether to wake, start or set off anything. `@operator`'s calendar, open to every other employee, does not exist for it. |
| C94 | (Proposed, not built. Amends C84 and C85 for board members.) Nothing a member or their employee starts runs unheld, and their words are never handed to a turn that isn't held, with two exceptions that are there today: a company employee reads a Todo or comment, and a board's owner answers a question one asked. A member's employee has no part in the second. Their employee and the company's reach each other in neither direction: no message, delegation, start, assignment, tag or answer. Inbound is closed too because words sent to a private chat are seen by nobody but the member. On a shared board the employee makes and comments as the member may by hand, with no assignee, no auto-start, no hook and no mention. On their personal board a member may assign and start their own employees, and may edit a tree that has an agent in it only if every assignee and linked session in it is held, read in the write. Hooks, cron, the board walk, the Dispatcher and auto-start never start one; a repeating Todo may (C89). |
| C95 | (Proposed, not built.) Member chat is new routes under `/api/member/chats` and frames for those chats on the socket members have: list, open, start, write, stop and archive, for their own employees' held chats alone. Anything else answers as a chat that doesn't exist. `memberMaySendMessages` answers for these. Voice, which asks it today, gets a question of its own that answers no: it spends on a provider outside the limit. |
| C96 | (Proposed, not built.) Off until an owner allows it for that member, in `member_employee_allowance` (new): a monthly limit in dollars, required and with no default; the engines and models, from those that can be held and have a known price; and the account they run on. The limit counts chats, Todo work and scheduler runs together, each turn in the month it ran, is asked before every turn, and stops all three. Turning a member off leaves the scheduler running without an employee and keeps the limit over it; 0 stops that too. A member never allowed has the scheduler as today. At most two turns at once for a member, so it can be passed by two turns and no more. The company's allowance on a subscription is shared all the same, and the page says so. |
| C97 | (Proposed, not built.) Every owner sees, for each member's employee, its name, engine, model, number of chats, whether one runs, cost, and a hold that failed; never what is said, a chat's title, the persona or a personal Todo. An owner may stop one or all and turn it off. Turning it off stops their chats and Todo work at once, disabling the account stops everything, and both keep what there is; deleting the account removes the employees and leaves the chats stored and closed. The member is told where they add one that it is stored on the company's machine. |

## One operator and personal departments (agreed)

Agreed on 2026-12-16 and not built, board members' employees (C91 to C97) still proposed. The `path:line` table of what exists, the design and the rule
for each table are in [personal-department.md](personal-department.md), the calls are C78 to C97
above, and the units are the last section of [tasks.md](tasks.md). No existing table changes shape and no
tool is added: a personal employee uses the tools every employee has and a board member's has fewer, so the manifest budget does not move.

## Phases

The build order, waves and streams are in [tasks.md](tasks.md) (calls C20 to C22). In
short: wave 1 builds the foundations, the pure placer and the web shell side by side; wave 2
the privacy read side, the placer's storage and repair service, the Todo time fields and
Google's OAuth and client; wave 3 the rest of privacy, the calendar views, scheduler runs
and Google sync; wave 4 the agent tool, repeating Todos, hooks and notifications, settings
and the conformance pass. No wave runs more than five streams. Streams B2, B3, E, G1 and G2
are reviewed by principal QA, the rest by senior QA, and every stream's PR is checked by
the principal before it merges into `feat/todo-calendar`.

## Risks

| # | Risk | Mitigation |
|---|---|---|
| R-a | Google may expire grants of unverified production apps, or tighten sensitive scopes. | The sync health check tells the user once; the dedicated-calendar design still works with fewer scopes; verified in the first sync task on a test account. |
| R-b | The privacy gate misses a route. | SC-010 red tests per route; the write gate is table-driven and checked against `SCOPED_ROUTES`, and a read inventory test fails on any `GET` route without a reader rule. |
| R-c | Hourly sessions cost more than expected. | Time passing never starts a session; the fingerprint skip; per-user daily run and monthly cost caps; an instance concurrency cap; the operator's allow-list of engines, models and employees; the repair placer doing most work without a session. |
| R-d | Session adjustments fight the repair placer. | Repair never moves a valid block; only replan does, and only inside a run. |
| R-e | OAuth tokens in `secrets/` are included in backups. | Stated in the docs; a backup option to exclude `secrets/calendar/` is a task. Security sign-off by the operator before the release reaches `main` (G2 may merge into the integration branch first; there is no staging branch, so nothing is deployed before then). |
| R-f | Personal boards use Todo-id prefix space. | 17,576 prefixes; one per user is negligible. |

## Project Structure

### Documentation (this feature)

```text
specs/013-todo-calendar/
├── spec.md
├── plan.md            # this file
├── research.md        # decisions R1 to R13
├── data-model.md      # side tables, states, owners
├── quickstart.md      # how to try each phase on a sandbox
├── contracts/
│   ├── calendar-api.md      # HTTP routes
│   ├── mcp-calendar.md      # the gated tool and the run toolset
│   └── config-file.md       # the per-user config file
├── checklists/requirements.md
└── tasks.md           # /speckit-tasks
```

### Source Code (repository root)

```text
packages/hundredfold/src/
├── calendar/
│   ├── schema.ts            # side-table DDL, soundness checks
│   ├── store.ts             # reads and writes, change records
│   ├── time.ts              # zones, date-only, 5-minute grid
│   ├── placer/              # pure placement, deadline states
│   ├── repair-service.ts    # debounced per-owner repair, deadline sweep
│   ├── runs/                # cron action, fingerprint, session start, validate, undo
│   ├── series.ts            # repeating Todos
│   ├── privacy/             # board privacy, readable boards, marks, gate
│   ├── google/              # OAuth, REST client, sync loop, two-way rules
│   └── routes.ts            # /api/calendar/*
├── mcp/calendar-tools.ts, mcp/calendar-run-tools.ts
└── (edits) work-items/, gateway/, board-walk/, board-hooks/, accounts/, cron/
packages/hundredfold/template/
├── calendar.md              # config template, seeded per user with wx
├── skills/calendar-scheduler/SKILL.md   # the run's instructions
└── skills/calendar/SKILL.md             # args per op of the calendar tool
packages/web/src/routes/calendar/   # view, blocks, strip, drawer, sheets, settings
docs/calendar.md                    # user documentation, Google setup
```

**Structure Decision**: one new gateway module, `calendar/`, owns the feature; edits to
existing modules are limited to the hook points in the tables above.
