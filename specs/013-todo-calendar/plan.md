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
gets a calendar view (phone day view first) built from the shared tokens, with no
calendar library.

## What already exists (Principle VII)

Lines verified against `origin/main` at `ade98fa2d`. `G/` = `packages/hundredfold/src/`,
`W/` = `packages/web/src/`, `E/` = `packages/gateway-events/src/`, `T/` =
`packages/hundredfold/template/`.

### Todos, dates and storage

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/work-items/migrate.ts:60` | `WORK_ITEMS_TABLE_DDL` (`due_at` :72, `department` :66) | untouched: no column is added |
| `G/work-items/migrate.ts:494` | `REQUIRED_TABLE_SQL`: exact shape of every table, checked at boot | every new table registered here |
| `G/work-items/migrate.ts:534` | `V2_ADDITIVE_TABLES`: additive tables in ship order (the migration mechanism) | every new table appended here |
| `G/work-items/migrate.ts:655` | `verifyCurrentWorkItemSchema`: refuses boot on drift | the reason all new data is side tables |
| `G/work-items/migrate.ts:766` | boot row-soundness checks (`startDateRowsAreSound`) | pattern for each new table's check |
| `G/work-items/migrate.ts:104` | `idx_work_items_due` | used by the calendar range read on deadlines |
| `G/work-items/department-scopes-schema.ts:1` | `department_scopes`: "never a column on departments or work_items" | **template** for `board_privacy` |
| `G/accounts/schema.ts:78` | `todo_people` side table (no foreign key) | **template** for per-Todo and per-person tables |
| `G/accounts/schema.ts:12` | `users` table, no time zone | time zone goes in a side table |
| `G/work-items/start-date.ts:17` | `work_item_start_dates` side table | the precedent for dates outside `work_items` |
| `G/work-items/start-date.ts:97` | `startDateHold`: holds a first start from backlog | unchanged; FR-015 adds "not before" in the placer only |
| `G/gateway/work-item-query.ts:56` | `ISO_DATE_OR_INSTANT`: the API already takes a time of day | reused for every new time field |
| `G/work-items/store.ts:78` | `WorkItem` (`dueAt` :93, `startAt` :95) | gains no fields; scheduling is a separate read |
| `G/work-items/store.ts:152` | `ListWorkItemsFilter` (`since`/`until` on `updated_at`, :186) | rejected for ranges; the calendar has its own range read |
| `G/work-items/store.ts:283` | `appendWorkItemEvent`: single event emitter, taps board hooks (:320) | scheduling edits emit through it |
| `G/work-items/store.ts:879` | date edits write `metadata_edited` with `updatedFields` (:884) | scheduling edits do the same |
| `G/gateway/todo-edit-authority.ts:10` | `TODO_CONTENT_FIELDS`: any session may set dates | scheduling fields join the content class |
| `G/accounts/member-input.ts:52` | `OPERATOR_ONLY_FIELDS` (members cannot set dates) | members may set scheduling fields on boards where they collaborate (call C9) |
| `W/routes/todos/pickers/picker-contents.tsx:273` | picker writes 12:00 UTC due / 00:00 UTC start | replaced by a date-or-time picker |
| `W/routes/todos/board/card.tsx:64` | `formatDue` in the browser's zone | moves to the user's zone |
| `W/lib/todos.ts:263` | `matchesDueFilter` from local midnight | moves to the user's zone |

### Boards, privacy and dispatch

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/work-items/migrate.ts:300` | `departments` registry (slug, prefix) | personal boards are rows here |
| `G/work-items/store.ts:494` | `ensureDepartmentRegistered`: boards are created implicitly | used to create personal boards |
| `G/work-items/departments.ts:33` | `pickFreePrefix`: each board takes a 3-letter prefix | personal boards take one each |
| `G/work-items/department-scope.ts:4` | `DepartmentScope` open/scoped/dedicated: confines employees | rejected as a privacy flag: it does not limit readers |
| `G/work-items/board-of.ts:7` | `boardOfTodo`: a Todo's board is its root's | every privacy check uses it |
| `G/accounts/board-members.ts:4` | `BoardRole` viewer/collaborator/owner | membership of a private board |
| `G/accounts/member-access.ts:78` | `todoAccess`: the one member read rule | **extended** with the private flag |
| `G/accounts/member-serialise.ts:387` | `visibleRelations`: drops relations a member cannot hold | **reused** for operator and employee payloads |
| `G/work-items/store.ts:546` | `workItemWhere`: shared WHERE for list, search, global search (`rootDepartment` :589) | **extended** with a readable-boards clause |
| `G/gateway/api.ts:2436` | `GET /api/work-items`: no reader filter | narrowed for private boards |
| `G/gateway/search-api.ts:155` | Todo search: no reader filter | narrowed |
| `G/search/todo-results.ts:62` | global search Todos | narrowed |
| `G/work-items/relations.ts:199` | `listRelations` returns the other Todo's title | filtered through `visibleRelations` |
| `G/gateway/department-scope/redact.ts:36` | scoped redactor; leaves titles (:29) | rejected for privacy: titles leak |
| `G/gateway/server.ts:827` | operator `company:changed` broadcast, unfiltered | filtered per private board |
| `G/accounts/member-feed.ts:71` | `memberFrameFor`: member socket filter | **extended** |
| `G/board-walk/board.ts:177` | `listOpenTodos`: every open Todo into the walk's prompt | private boards excluded |
| `G/board-walk/board.ts:91` | `noAutoStartReason` (`@operator` skip :93) | personal-board reason added |
| `G/gateway/todo-dispatch.ts:234` | `preSpawnRefusal`: Dispatcher choke point (button, walk, recovery, sweeps) | personal-board refusal added |
| `G/gateway/api.ts:3812` | delegation to an existing Todo: bypasses `preSpawnRefusal` | refusal added |
| `G/gateway/todo-employee-session.ts:209` | `wakeOnTodo` (mention/reply wakes): bypasses the Dispatcher | refusal added |
| `G/board-hooks/dispatcher.ts:46` | `processEvent` (gate point before `fireHook`) | private boards: no hook to non-members |
| `G/gateway/api.ts:1404` | pre-route gate for identified (MCP) callers, before `handleScopedCaller` | **the private-mark gate goes here** |
| `G/gateway/department-scope/gate.ts:273` | `handleScopedCaller`: table-driven gate | **pattern followed** by the private-mark gate |
| `G/gateway/department-scope/rules.ts:59` | `SCOPED_ROUTES`: write routes classified by kind | reused to classify refused routes |
| `G/gateway/api.ts:2012` | GET session messages: checks existence only | narrowed for marked sessions |
| `G/gateway/api.ts:3605` | GET session transcript | narrowed |
| `G/gateway/search-api.ts:77` | `searchMessagesRoute`: no scoping | narrowed |
| `G/work-items/dispatch-config.ts:308` | `skillsPromptPrefix`: per-Todo instruction prefix | **carries the private-board notice** |
| `G/board-hooks/actions.ts:11` | `runSpawnAction`: skips the per-Todo prefix | adds the notice |
| `G/gateway/api.ts:3110` | Todo comments, any caller | narrowed |
| `G/gateway/api.ts:3330` | Todo attachments, any caller | narrowed |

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
| `G/shared/types.ts:1080` | `HundredfoldToolset` | gains `"calendar-run"` |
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
| `G/backup/archive.ts:9` | `secrets/` is in backups | stated risk R5 |
| `G/gateway/remote-mcp/access-jwt.ts:3` | inbound JWT check only | rejected: no outbound OAuth exists to reuse |

### Web

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `W/lib/app-routes.ts:17` | `APP_ROUTES` (before the plugin catch-all :39) | `calendar` route added |
| `W/main.tsx:104` | `routeElements` (a missing entry is dropped silently, :148) | entry added |
| `W/lib/nav.ts:56` | `BASE_NAV_ITEMS`; phone tab bar capped (`primaryHrefs` :95) | Calendar in the nav; on phones under More and in the board view switch |
| `W/routes/chat/layout/tab-kind.ts:21` | `PaneTabKind`: Todos is a chat-pane tab on desktop | gains `calendar` |
| `W/routes/member/member-routes.tsx:24` | members' own route tree | gains `/calendar` |
| `W/routes/todos/board/board-view-switch.tsx:14` | phone Board/List switch | gains Calendar |
| `W/routes/todos/board/phone-board.ts:11` | `useIsBoardMobile` (700 px) | the calendar's phone breakpoint |
| `W/routes/todos/board/use-board-drag.ts:50` | pointer drag, long-press 300 ms (:16) | **pattern followed** for block drag on desktop |
| `W/routes/todos/board/phone-board.ts:30` | phone drag off (`PHONE_CARD_MOVE = "menu"`) | phone moves blocks with a sheet, not drag |
| `W/routes/glass-identity.css:83` | the one palette (`light-dark()`) | calendar uses tokens only (FR-007) |
| `W/routes/globals.css:170` | spacing tokens | used |
| `W/lib/cron-utils.ts:261` | `tzFormatter`: cached `Intl.DateTimeFormat` per zone | reused for zone display |
| `W/lib/api.ts:616` | allowed list params (no date range) | calendar uses its own endpoint |
| `W/hooks/use-query-invalidation.ts:83` | `company:changed` invalidates `['work-items']` | calendar keys sit under it |
| `W/routes/todos/needs-you-support.ts:6` | `AttentionKind` | gains `deadline` |
| `W/lib/settings.ts:37` | settings in localStorage (per device) | rejected for the time zone |
| `W/routes/settings/page.tsx:62` | settings page | gains a Calendar section |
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
| IV. Footprint Ladder | Scheduling fields on Todos: rung 3, a config-gated `calendar` tool, off unless the instance turns the calendar on, so the default manifest stays at 53 tools and 4760 tokens. Scheduler run: a confined toolset like the board walk's, on no other session's belt. Arithmetic in research R4. Rung 1 (extending `edit_work_item`) rejected: it taxes every session even with the calendar off. |
| V. No speculative infrastructure | Each table and config key has a consumer in the spec. Owners are person slots (`@operator`, `user:<id>`) already used by `todo_people`; no owner abstraction is added for story 10. Only Google ships; no provider interface is extracted until a second provider exists (FR-066 asks only that adding one changes no scheduling code, which keeping Google behind `calendar/google/` meets). |
| VI. Tests that can fail | Placer, deadline states, repeat rules, sync conflict rules and the privacy gates are branching logic with injected clocks and red tests (SC-007, SC-009, SC-010). No snapshot tests. |
| VII. `file:line` table | Above, re-verified at `ade98fa2d`. |
| VIII. Comments | Comments made false by the change are fixed with it: `CronJob`'s comment on actions ignoring runner fields (`G/shared/types.ts:680`) and the board-hooks doc's "time-based events out of scope". |

No violation needs Complexity Tracking, with one note: the number of new tables (18) is
the size of the feature, not an abstraction.

## Design

### 1. Data (data-model.md)

All new state lives in side tables registered in `REQUIRED_TABLE_SQL` and appended to
`V2_ADDITIVE_TABLES`, each with a frozen-shape test and a row-soundness check. Owners are
person slots: `@operator` (an operator with no user account) or `user:<id>`. Times are UTC
instants; zones are IANA names; dates without a time are kept with a `date_only` flag in
`todo_time_precision`, so a deadline with no time means "the whole day in the owner's zone".

The existing date-only values are not rewritten. A one-time backfill marks a deadline at
exactly 12:00 UTC or a start at 00:00 UTC (what the picker wrote) as date-only, which keeps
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
- **Deadline states** (FR-032) are computed in both modes from the plan, the margin and
  `now`; a time-based sweep re-evaluates them every 5 minutes so "missed" arrives on time.

Greedy placement was chosen over a solver (research R1): it is explainable in the run record,
fast, and the session can improve on it.

### 3. Scheduler runs

- A built-in cron job `calendar` (action `calendar`, `0 * * * *`), seeded **disabled** with
  its own marker; enabled when the first user turns a calendar on (FR-052). The handler
  loops over owners with calendars on.
- Per owner: compute a change fingerprint of everything FR-053 lists since the last applied
  run; if unchanged, record a skip and start nothing. Check the runs-per-day cap and
  `runnerRefusal`. A durable `calendar_runs` row with status `running` is the single-flight
  lock (FR-055); rows left `running` at boot are closed as interrupted.
- The session is started with `spawnSession`: the employee from the owner's config, none by
  default; engine, model and effort from the config, then the cron job's overrides. Its MCP
  surface is the `calendar-run` toolset only: `calendar_run_context` (the snapshot and the
  placer's replan) and `calendar_run_submit` (the change set and a summary). The prompt is
  the shipped `calendar-scheduler` skill body, the owner's config file, and the run id.
- Submission is validated against the current state (FR-056): each change is checked
  against FR-021 to FR-026 and against manual edits newer than the run's start; rejected
  changes are recorded one by one, the rest apply in one transaction, then repair runs.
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
its own writes from the user's edits. Linked events are patched only in title and time.
Scopes are the smallest set that meets FR-061 to FR-064, confirmed on a test account in
the first sync task (research R7).

### 5. Privacy

- `board_privacy` holds the private flag and, for a personal board, its owner. Personal
  boards are created on first use with `ensureDepartmentRegistered` and a free prefix.
- **Reads**: `workItemWhere` gains a readable-boards clause computed per caller (members
  through `todoAccess`; employees through department membership and grants; the operator
  through membership, so other users' personal boards are hidden in the app). Relations go
  through `visibleRelations`; feeds through `memberFrameFor` and a new operator-socket
  filter; comments, attachments and linked-session routes check the Todo's board.
- **Dispatch**: a personal-board refusal at `preSpawnRefusal`, `noAutoStartReason`,
  delegation to an existing Todo, `wakeOnTodo` and hook dispatch; the board walk's digest
  excludes private boards.
- **Instructions**: `skillsPromptPrefix`, hook spawns and calendar tool results carry a
  private-board notice (FR-077).
- **Marks and refusals**: when the gateway serves private content to an identified session it
  records a mark. A gate beside `handleScopedCaller` refuses a marked session's note writes,
  Todo and comment writes on boards with non-member readers, and delegation, spawn or
  messages to non-members; transcript, message and search routes return a marked session
  only to members (FR-078).

### 6. Agent tools

One gated core tool, `calendar`, built only when `calendar.enabled` is true (the
`notesEnabled` pattern), with an `op` field: `read`, `set_todo`, `block`, `time_off`,
`override`, `pin`, `skip`, `link_event`, `run`. It goes through the same HTTP routes as
the web app, so authority, privacy and audit are enforced once (contracts/mcp-calendar.md).

### 7. Web

A calendar view built in-house on CSS grid with the shared tokens: week and day layouts on
desktop (a chat-pane tab kind, like Todos), a day layout on phones (under More, and as a
third option in the board view switch). The deadline strip, at-risk drawer, unscheduled
side list, desktop drag (the `useBoardDrag` pattern), a move sheet on phones, the
date-or-time picker, a Calendar settings section (time zone, schedules, buffers, Google,
config file editor), a `deadline` attention kind, and the private-board toggle. Theme
follows FR-007: only tokens, no concept hard-wired.

## Calls made in planning

Reversible decisions taken without the operator, on the operator's instruction to act on
recommendations. research.md gives the reasoning for each.

| # | Call |
|---|---|
| C1 | Greedy deterministic placer, no solver library (R1). |
| C2 | No calendar, date or drag library; `@internationalized/date` (already a dependency) for zones (R2, R3). |
| C3 | One gated `calendar` MCP tool (rung 3) plus a confined run toolset; `edit_work_item` untouched (R4). |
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

## Phases

The build is split into child Todos for the senior developer (Q1 asked for small jobs).
tasks.md gives the task list; each phase is one or more children, reviewed by senior QA.

| Phase | Content | Depends on | Rough effort |
|---|---|---|---|
| 1 Foundations | side tables, time precision, per-user zone, scheduling fields API, calendar range read | none | 3 days |
| 2 Privacy | private flag, personal boards, read filters, dispatch refusals, notices, marks and gate | 1 | 4 days |
| 3 Placer | placer (repair, replan), buffers, deadline states, warnings | 1 | 4 days |
| 4 Web calendar | view, pickers, settings, attention kind, private toggle | 1, 3 | 5 days |
| 5 Scheduler runs | cron action, config file, skill, run toolset, validation, records, undo, triggers | 3 | 4 days |
| 6 Agent tool | gated `calendar` tool and its budget test | 1, 3, 2 | 1.5 days |
| 7 Google sync | OAuth, read, write, two-way rules, linking, disconnect | 3 | 5 days |
| 8 Repeating Todos | series, occurrences, stacking, skipping | 3 | 3 days |
| 9 Hooks | calendar hook events and their run log | 5 | 1.5 days |

Phases 2, 3 and 7 can run in parallel after phase 1; 4, 5, 6, 8 and 9 follow. About 31
developer-days in total.

## Risks

| # | Risk | Mitigation |
|---|---|---|
| R-a | Google may expire grants of unverified production apps, or tighten sensitive scopes. | The sync health check tells the user once; the dedicated-calendar design still works with fewer scopes; verified in the first sync task on a test account. |
| R-b | The privacy gate misses a route. | SC-010 red tests per route; the gate is table-driven and the table is checked against `SCOPED_ROUTES` so a new write route without a classification fails a test. |
| R-c | Hourly sessions cost more than expected. | The fingerprint skip, the daily cap, and the repair placer doing most work without a session. |
| R-d | Session adjustments fight the repair placer. | Repair never moves a valid block; only replan does, and only inside a run. |
| R-e | OAuth tokens in `secrets/` are included in backups. | Stated in the docs; a backup option to exclude `secrets/calendar/` is a task. Security sign-off by the operator before phase 7 merges. |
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
└── skills/calendar-scheduler/SKILL.md
packages/web/src/routes/calendar/   # view, blocks, strip, drawer, sheets, settings
docs/calendar.md                    # user documentation, Google setup
```

**Structure Decision**: one new gateway module, `calendar/`, owns the feature; edits to
existing modules are limited to the hook points in the tables above.
