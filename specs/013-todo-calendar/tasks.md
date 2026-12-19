# Tasks: Calendar and Auto-Scheduling for Todos

Input: spec.md, plan.md, research.md, data-model.md, contracts/, quickstart.md.
`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`, `T/` = `packages/hundredfold/template/`.

Regenerated 2026-12-14 for parallel work (plan calls C20 to C25). The tasks are the
earlier T001 to T089, unchanged in substance, plus T017a, T031a, T039a, T039b, T046a, T046b, T052a and T080a; they are grouped
into **streams**, and streams into **waves**.

## How the work ships

- **Integration branch** `feat/todo-calendar`, cut from `spec/todo-calendar` (call C20).
  Each stream is one branch, `feat/todo-calendar-<stream>` (for example
  `feat/todo-calendar-c1`), cut from the integration branch at the start of the stream, and
  one PR against the integration branch. One PR from the integration branch to `main`
  carries the release; `calendar.enabled` stays off by default throughout (on by default since,
  call C51).
- **Waves.** A wave's streams run in parallel; no wave has more than five. A stream starts
  when every stream it depends on has merged into the integration branch, so a stream may
  start before the rest of its wave has finished, and late streams of one wave may overlap
  the next as long as no more than five run at once.
- **Review.** Each stream's PR is reviewed by the QA tier in its row before it merges, then
  checked by the principal for fit with the other streams. The principal merges it into the
  integration branch and takes `main` into that branch between waves.
- **Inside a stream** tasks run in the order listed unless marked `[P]` (different files, no
  dependency on an unfinished task of the stream).

## Rules for every stream

- Re-verify the plan's `path:line` rows the stream touches before starting (verified at
  `0de6e984f`).
- Tests follow Principle VI: branching logic, time and boundary cases with injected clocks;
  red tests where the spec names one (SC-007, SC-009, SC-010); no snapshot tests.
- GitHub Actions is off on this repository, so the local run is the gate. While iterating,
  run only the tests for the files touched, capped (`vitest run <files> --maxWorkers=4`).
  Once, before asking for review: `pnpm typecheck`, `pnpm lint`, `pnpm test` (capped
  workers, `nice -n 10`), `pnpm build` and `node scripts/check-footguns.mjs --diff
  origin/feat/todo-calendar`, with the output in the PR.
- Every new table: DDL constant, `REQUIRED_TABLE_SQL`, `V2_ADDITIVE_TABLES`, a row-soundness
  check, and a frozen-shape test. Streams append to `V2_ADDITIVE_TABLES` in the order they
  merge into the integration branch (the whole release ships at once, and missing additive
  tables are created whatever their order); the later stream rebases and appends after.
- Anything under `T/` changed: regenerate and check the instance migration bundle.
- UI follows the Hero design on `main` (spec FR-007, FR-007a; plan §7): Hero tokens and
  the shared primitives only (one dialog, popover, menu and tab system), every destination a
  tab, no raw colours, no `.glass-*` classes, states shown with text as well as colour.
  Each UI task attaches screenshots of every state at 1440×900 and 390×844, light and dark,
  next to the matching Hero mock-up, with zero AA contrast failures and nothing clipped.
- QA diffs every route the stream adds against contracts/calendar-api.md, endpoint by endpoint.
- Docs the change makes false are fixed in the same PR (Principle VIII).
- The repository is public: no internal ids, hostnames or names of people or projects in
  code, commits or PRs.

## Waves and streams

| Wave | Stream | Content | Producer | QA | Depends on |
|---|---|---|---|---|---|
| 1 | A | Foundations | senior | senior | none |
| 1 | C1 | Pure placer | senior | senior | none (types first, T031a) |
| 1 | D1 | Web shell: rail section, calendar tab, nav, feature flag | senior | senior | none |
| 2 | B1 | Privacy, read side | senior | principal | A |
| 2 | C2 | Placer storage, routes, repair service, warnings | senior | senior | A, C1 |
| 2 | D2 | Todo time fields in the web app | senior | senior | A, D1 |
| 2 | G1 | Google OAuth and REST client | senior | principal | A |
| 3 | B2 | Personal boards, board changes, dispatch refusals, notices | senior | principal | B1 |
| 3 | B3 | Session reads, marks, the gate, calendar redaction, realtime and member access | senior | principal | B1, C2 |
| 3 | D3 | Calendar views: grid, strip, sidebar, phone home, editors | senior | senior | C2, D1, D2 |
| 3 | E | Scheduler runs and the config file | senior | principal | B1, C2 |
| 3 | G2 | Google sync, two-way rules, disconnect, docs | senior | principal | C2, G1 |
| 4 | F | Agent tool | senior | senior | B2, B3, E, G2, H |
| 4 | H | Repeating Todos | senior | senior | C2, D3 |
| 4 | I | Hooks and notifications | senior | senior | E |
| 4 | D4 | Settings, runs history, live wiring, Hero conformance | senior | senior | B2, D3, E, G2, H |
| 4 | G3 | Member Google connect | senior | principal | B3, G2 |
| 4 | J | User documentation | junior | junior | B3, E, F, G2, G3, H, I |

Streams added during the build, for gaps found in review, in the docs and in `main`. They have no task numbers; the calls
they made are in plan.md.

| Stream | Content | Producer | QA | Calls |
|---|---|---|---|---|
| A2 | Who may own a calendar; whole-day dates with the calendar off | senior | senior | C26 to C28 |
| B2a | A board's creator can remove any member, the instance owner included | senior | principal | C33 |
| D4a, D4b | Stream D4 in two halves: the settings page; runs history, live wiring and suggested estimates on blocks | senior | principal | |
| D5 | Monthly limit on models with no known price; members' scheduling fields and calendar link; Google event actions | senior | principal | |
| K | A member's scheduler runs are readable only by that member | senior | principal | C38 |
| M, M2 | `main` taken in twice, with the privacy rules on its new routes and connections | senior | principal | C43, C45, C47 |
| N | Google event actions in recent changes; employees on a personal board from the app; deadline days of repeating Todos; busy time without a title | senior | principal | C44, C46 |
| O | Undo puts a deleted block back where it was; scheduling fields from a session with private content | senior | principal | C49, C50 |

```text
A ──► B1 ──► B2
B1, C2 ──► B3, E
A, C1 ──► C2 ──► D3 (also D1, D2), G2 (also G1), H (also D3)
A, D1 ──► D2
A ──► G1
E ──► I
B2, B3, E, G2, H ──► F
B2, D3, E, G2, H ──► D4
B3, G2 ──► G3
B3, E, F, G2, G3, H, I ──► J
C1, D1: no dependency (wave 1, beside A)
```

Wave 4 starts H and I first; F, D4 and J start as H (and for J, F and I) merge.

**Gates on the release reaching `main`** (not on merges into the integration branch):
the operator's security sign-off on tokens in backups (plan R-e), and T072's live scope
check on a Google test account (FR-068). The test account and OAuth client are asked of the
operator at the start of wave 1.

Story 10 has no tasks in this release. The closing task, T089 (end-to-end run of
quickstart.md on a sandbox, evidence on the integration PR), is the principal's, after
wave 4.

## Wave 1

### Stream A: Foundations

Producer senior, QA senior. Depends on: none. D1 owns the `calendar.enabled` key and the `calendarEnabled` feature flag; T002 adds the rest of the `calendar` config block beside it. Checkpoint: scheduling fields and dates with times round-trip through the API.

- [x] T001 Create the module skeleton `G/calendar/` (`schema.ts`, `store.ts`, `time.ts`, `routes.ts`) and register the routes behind `calendar.enabled` in `G/gateway/api.ts`
- [x] T002 [P] Add the instance keys of data-model.md "Configuration" to `G/shared/config-types.ts`, with problems validation in `G/shared/config.ts`; the client secret is matched by `isSensitiveConfigKey` (`G/gateway/config-payload.ts`) and withheld from children (`G/shared/child-env.ts`)
- [x] T003 [P] Time helpers in `G/calendar/time.ts`: zone validation, start of day in a zone, date-only to instant range, offset-less local date-times read in a given zone, 5-minute grid rounding, working-day counting; tests across both daylight-saving changes
- [x] T004 Side tables `calendar_owners`, `todo_schedule`, `todo_time_precision`, `calendar_schedules` in `G/calendar/schema.ts`, registered in `G/work-items/migrate.ts`; frozen-shape tests and soundness checks
- [x] T005 Date-only backfill (research R9) at boot with a state marker, in `G/calendar/backfill.ts`; test: picker-written values are flagged, typed times are not, a second boot does nothing
- [x] T006 Accept date-times without an offset (FR-011): widen `ISO_DATE_OR_INSTANT` and `readStartAtField` (`G/gateway/work-item-query.ts`) and the inline `dueAt` parse in `G/gateway/api.ts` to read them in the caller's zone; `PATCH /api/work-items/:id` gains `dueDateOnly`/`startDateOnly`
- [x] T007 `GET`/`PATCH /api/work-items/:id/schedule` per contracts/calendar-api.md, with `expectedVersion`, authority as content fields (`G/gateway/todo-edit-authority.ts`) and the collaborator rule for members (`G/accounts/member-input.ts`, research R11); emits `metadata_edited` with the scheduling fields through `appendWorkItemEvent`
- [x] T008 `GET`/`PATCH /api/calendar/settings`: enabling seeds the owner row and the two default schedules and sets the zone
- [x] T009 Calendar range read `GET /api/calendar` returning schedules, overrides, deadlines (via `idx_work_items_due`) and Todos with remaining minutes; blocks and busy arrive in later units
- [x] T010 [P] Per-user time zone in the account routes (`G/accounts/routes-account.ts`) backed by `calendar_owners.time_zone`, with the operator-without-user fallback to `@operator`

### Stream C1: Pure placer

Producer senior, QA senior. Depends on: none (types first, T031a). Pure functions under `G/calendar/placer/` only, tested on fixtures with an injected clock. Repair, replan, freeze window, pins never moved (SC-007 red test at the placer level), deadline states from a replan dry run, at-risk list and day load. No routes, tables or services: C2 wires them. T088's placer half (repair under 50 ms for 200 Todos over 14 days) is checked here.

- [x] T031a Placer types in `G/calendar/placer/types.ts`, written first: the snapshot (`schedules`, `overrides`, `busy` with expanded repeats, `external`, `buffers`, `pinned`, `fixed`, schedulable Todos with remaining minutes, chunk rules, daily cap, deadline and kind, start date, priority, age), `now`, `mode` (`repair` or `replan`), and the result (adds, moves, removes, each with a reason; the at-risk list; deadline states; day load), all from data-model.md. No store imports: the placer is pure
- [x] T031 [P] [US4] Placer core in `G/calendar/placer/place.ts`: free-time computation from schedules, overrides, busy, external events (not ignored ones), pins and buffers (FR-021, FR-025, FR-029, FR-029a), including repeating busy blocks; tests on fixtures
- [x] T032 [US4] Placer ordering and chunking (FR-015, FR-023, FR-024, FR-027, FR-038) in `G/calendar/placer/order.ts`; tests: hard deadline outside hours, no-chunks, final short remainder, daily cap spreading
- [x] T033 [US4] Repair and replan modes (plan §2), freeze window (FR-026), pins never moved (FR-022, SC-007 red test), past blocks untouched (FR-031), a reason on every block (FR-039)
- [x] T034 [US4] Deadline states from a replan dry run, never from repair's placement (plan §2); the at-risk list (FR-030), why at risk (FR-033), day load (FR-035) in `G/calendar/placer/risk.ts`; tests at each margin boundary and a test that a new urgent Todo behind valid blocks is not `will_miss` when a replan meets its deadline

### Stream D1: Web shell: rail section, calendar tab, nav, feature flag

Producer senior, QA senior. Depends on: none. The Calendar sidebar and the calendar tab render a placeholder state ("Calendar is off" / empty day) drawn in Hero tokens; their content comes in D3. Owns `calendar.enabled` in config types and `calendarEnabled` on `GET /api/features`.

- [x] T040 [US1] Route, rail, section and tab: `PaneTabKind` gains `calendar` (`W/routes/chat/layout/tab-kind.ts`) with `CALENDAR_TAB_ID` beside `TODOS_TAB_ID` (`W/routes/chat/layout/core-tab-ids.ts`), so the full calendar is an ordinary titled doc tab, never collapsed to an icon (call C19); `calendarKind` in the tab registry (`W/components/shell/tabs/registry.ts`, after `todosKind`) so `/calendar` opens or focuses the one tab, with an open intent beside `TODOS_TAB_HREF` (`W/lib/todos-tab-entry.ts`) and its icon in `kindIcon`; `CALENDAR_SECTION` (`W/components/shell/shell-section.tsx`) makes the rail's Calendar item a section: the desktop rail draws it as `CalendarRailRow` after `ConsolesRailRow` (`W/components/pill-nav.tsx`), a button calling `shell.pick` (a link with the section state outside the workspace), never as a `NavItem` link, while the phone bar keeps the `/calendar` item; `useWorkspaceSection` and `toggleWorkspaceSidebar` (`W/routes/chat/use-workspace-section.ts`) and `useSidebarToggle` give the section its own fold, `W/routes/chat/sidebar-column.tsx` shows its sidebar, and `lastSidebarSection` remembers it but falls back to Chats when the calendar is off; `APP_ROUTES` (`W/lib/app-routes.ts`), `PAGE_ROUTE_ELEMENTS` (`W/components/shell/page-routes.tsx`), `BASE_NAV_ITEMS` (`W/lib/nav.ts`), member routes (`W/routes/member/member-routes.tsx`); `GET /api/features` (`G/gateway/api.ts`) returns `calendarEnabled` (`config.calendar.enabled === true`) and `useFeatures` (`W/hooks/use-features.ts`) carries it, false in its error fallback, per contracts/calendar-api.md "Feature flag"; `navigationFor` (`W/lib/nav.ts`) takes `calendarEnabled` beside `notesEnabled`: with it off the rail and phone bar are unchanged; with it on the rail gains Calendar and the phone bar is `/`, `/todos`, `/calendar`, More, with Notes (when on) in More. Tests cover all four combinations of the two switches, the route's key with the switch on, off and missing, and a failed feature read leaving the nav unchanged. Tests also cover: the rail item switches the sidebar and leaves the open tabs alone, and is not a link to `/calendar`; the rail's top toggle folds the Calendar sidebar; a remembered Calendar section opens on Chats after the switch is turned off; View all and `/calendar` open or focus one calendar tab; switching section keeps it open; an inactive calendar tab keeps its title. The Board/List switch is unchanged

## Wave 2

### Stream B1: Privacy, read side

Producer senior, QA principal. Depends on: A. Every read path filtered for non-members; T012's tests and T014's "private boards only when named" default for identified sessions are the heart of it. T017a gives B2 and B3 the one detector they both need. QA regression-tests the existing Todo, search, session and dispatch flows with the calendar off and no private boards (call C20).

- [x] T011 [US11] Tables `board_privacy`, `board_employee_grants`, `session_requesters`, `session_private_marks` in `G/accounts/privacy-schema.ts`, registered; soundness: a personal board is private
- [x] T012 [US11] Session requesters (research R15) in `G/calendar/privacy/requesters.ts`: person-started sessions in the app; `@operator` for connector messages and connector voice calls; inherited with scope on spawn and delegation (`G/gateway/spawn-session.ts`, delegation route); the human assignee scoped to the Todo's board on dispatch (`G/gateway/todo-dispatch.ts`); the owner on calendar runs (recorded by stream E, where scheduler runs are first built). Tests per source, including: a session dispatched for user B on a shared Todo gets 404 on B's personal-board Todo; a connector session reads the operator's personal Todo; a scoped employee's requester never widens its department scope
- [x] T013 [US11] Membership and readable boards per caller in `G/calendar/privacy/readable.ts`: users through `todoAccess` (`G/accounts/member-access.ts`), employees through department and grants, sessions through employee or requester, the operator through membership (research R12); tests for each caller kind
- [x] T014 [US11] `workItemWhere` (`G/work-items/store.ts`) gains a readable-boards clause, and for identified sessions only the "private boards only when named" default (people in the app keep seeing their private boards in lists, Needs-you and search); list, `?ids=`, `GET /api/work-items/trees`, Todo search, global search and FTS results pass through it (`G/gateway/api.ts`, `G/gateway/search-api.ts`, `G/search/todo-results.ts`)
- [x] T015 [US11] Every `/api/work-items/:id/*` route, reads and writes (status, assign, PATCH, tree, comments, attachments, sessions, schedule), answers 404 to a non-reader; one guard before the per-Todo routes in `G/gateway/api.ts` and the route files outside it
- [x] T016 [P] [US11] Relations through `visibleRelations` for every caller (`G/accounts/member-serialise.ts`, `G/gateway/work-item-payload.ts`)
- [x] T017a [US11] Private-content detector in `G/calendar/privacy/detect.ts`: one function that, given a response's Todos (and the Todos behind its sessions, comments, relations and tree rows), returns the private boards it carries. T024's notice and T025's marks both call it and nothing else decides; tests per payload kind
- [x] T017 [P] [US11] Socket feeds: operator broadcast filter beside the broadcast in `G/gateway/server.ts`, and `memberFrameFor` (`G/accounts/member-feed.ts`)

### Stream C2: Placer storage, routes, repair service, warnings

Producer senior, QA senior. Depends on: A, C1. Wires C1's placer to tables and routes. Checkpoint: the placer keeps a calendar valid with no session; SC-002 and SC-007 pass through the API.

- [x] T029 [US3] Tables `calendar_day_overrides`, `calendar_busy_blocks`, `calendar_work_blocks`, `calendar_deadline_states`, `calendar_changes`; store functions in `G/calendar/store.ts`; every write records a change (FR-072)
- [x] T030 [P] [US3] Busy, time-off, override and schedule routes per contracts/calendar-api.md in `G/calendar/routes.ts`
- [x] T035 [US4] Repair service in `G/calendar/repair-service.ts`: debounced per owner on every relevant change, a 5-minute sweep for time-based states; applies repair as a change set with block versions bumped; time off clears a day within 1 minute (SC-002)
- [x] T036 [US4] Warnings (FR-033): attention items of kind `deadline`; the operator's connector through `notifyOperatorChannel` with the told-once marker released on failure; quick fixes as routes that apply and repair
- [x] T037 [P] [US4] Re-plan from now (FR-036) and day-load defer (FR-035) routes
- [x] T038 [P] [US5] Progress: `doneMin` on blocks and `progressMin` on the Todo, remaining recomputed, done or closed Todos lose future blocks (FR-014, FR-028)
- [x] T039 [P] [US4] Block routes (person-placed, move or resize pins, delete) and "what moved since seen" (FR-034)
- [x] T088 Performance check: placer repair under 50 ms for 200 Todos over 14 days; calendar read under 150 ms for a week

### Stream D2: Todo time fields in the web app

Producer senior, QA senior. Depends on: A, D1. The date-or-time picker and the Todo rail's Schedule group, against A's `/schedule` routes. "Add to calendar" is defined by plan call C25 (auto-schedule on; "Open in calendar" once placed). The deadline state and why-at-risk on the rail are D3's (T046a). D2's button only turns auto-scheduling on; D3's T046a switches it to "Open in calendar" (call C25). Screenshots per the UI rule.

- [x] T047 [US2] Date-or-time picker replacing the 12:00/00:00 UTC writes (`W/routes/todos/pickers/picker-contents.tsx`); `formatDue`, `formatDueLong`, `matchesDueFilter` in the user's zone (`W/routes/todos/board/card.tsx`, `W/routes/todos/task-page/rail-rows.tsx`, `W/lib/todos.ts`)
- [x] T048 [US2] Scheduling fields in the Todo rail's Schedule group as drawn in `todo.html`: estimate (with suggested and default marks), progress, chunking, daily cap, schedule, deadline kind, fixed time, auto-schedule, Add to calendar (`W/routes/todos/task-page/`)

### Stream G1: Google OAuth and REST client

Producer senior, QA principal. Depends on: A. Built and tested against a fake transport. T072 (the live scope check, FR-068) needs a Google test account and an OAuth client from the operator, asked for at the start of wave 1; if they have not arrived when the rest of G1 is done, T072 moves to G2's end, and it gates the release reaching `main`.

- [x] T069 [US6] Tables `calendar_connections`, `calendar_external_events`; token files under `secrets/calendar/` with mode 0600, never read by sessions (`G/shared/protected-home-entries.ts`)
- [x] T070 [US6] OAuth with PKCE and paste-back in `G/calendar/google/oauth.ts`: start, finish, state and verifier kept 10 minutes; refresh with backoff; status `auth_expired` told once
- [x] T071 [US6] REST client over `fetch` with fakeable transport in `G/calendar/google/client.ts`; dedicated calendar create, calendar list with ownership, incremental event reads with `syncToken` and full resync on 410
- [ ] T072 [US6] Scope check on a test account (research R7); record the final set in `docs/calendar.md`. On the same account check that the four scopes are granted as a set, that the calendar list names `dataOwner` on the user's own secondary calendars (without it they read as not owned, so linked events there are read-only), and that a full events read with `timeMin` and the client's `fields` mask returns `nextSyncToken` (without it every sync fails)

## Wave 3

### Stream B2: Personal boards, board changes, dispatch refusals, notices

Producer senior, QA principal. Depends on: B1. SC-009's red test per dispatch route.

- [x] T020 [US11] Personal boards and user boards: `GET /api/boards/personal` (created on first call via `ensureDepartmentRegistered` and a free prefix), `POST /api/boards` (private by default, the user its owner; call C16), `PATCH /api/departments/:slug {private, confirm}`, employee grants routes; personal boards refuse archive (`G/gateway/departments-api.ts`) and invites (`G/accounts/routes-boards.ts`) with `409 personal_board`
- [x] T021 [US11] Board-change rule: department move (`G/gateway/work-item-department-move-api.ts`) and reparent (`G/gateway/work-item-reparent-api.ts`) off a private board to one with other readers need the owner and `confirm`; onto a personal board, only its owner; tests for a reparent under a shared root
- [x] T022 [US11] Dispatch refusals for personal boards at `preSpawnRefusal` (`G/gateway/todo-dispatch.ts`), `noAutoStartReason` (`G/board-walk/board.ts`), delegation to an existing Todo (`G/gateway/api.ts`), `wakeOnTodo` (`G/gateway/todo-employee-session.ts`), capture-landing (`G/gateway/todo-capture-api.ts`) and hook dispatch (`G/board-hooks/dispatcher.ts`); non-member dispatch refused on other private boards; red test per route (SC-009). The non-member refusal is what keeps call C31 narrow: until it lands, a Dispatcher's non-member delegate reads that one Todo
- [x] T023 [US11] Board walk digest and tick log exclude private boards (`listOpenTodos` in `G/board-walk/board.ts`, `G/board-walk/store.ts`); hook payloads and the hook run log carry no private titles for non-member hooks
- [x] T024 [US11] Private-board notice (FR-077) added by the gateway to `skillsPromptPrefix` (`G/work-items/dispatch-config.ts`), hook spawns (`G/board-hooks/actions.ts`), delegation briefs, and every response carrying private content (single Todo, named lists, comments), so every Todo tool's result starts with it. Cover the sessions call C31 lets onto one private Todo (a Todo Dispatcher and its delegate)
- [x] T027 [P] [US11] Web: private toggle with confirmation, lock badge, personal board listed apart in the board switcher, "new board" for users (`W/routes/todos/`)

### Stream B3: Session reads, marks, the gate, calendar redaction, realtime and member access

Producer senior, QA principal. Depends on: B1, C2. SC-010's red tests and the read inventory test. Also owns the calendar's own privacy: T039a (redaction on `GET /api/calendar` with B1's readable rule, so there is no interim rule to swap) and T039b (realtime frames). Same regression rule as B1. Touches `G/gateway/api.ts` beside B2: B2 and B3 each keep their guards in their own files and add one call each at the pre-route gate.

- [x] T039a [US11] Redaction on `GET /api/calendar` for a viewer other than the owner (call C23, contracts/calendar-api.md "Reading"): a block whose Todo the viewer cannot read has no `title` or `todoId` and reads as busy; `external[]` carries `title` only for the owner and employees granted on the owner's personal board; deadlines and unscheduled Todos the viewer cannot read are left out. The readable check is B1's readable-boards rule. Tests per viewer kind
- [x] T039b [US11] Realtime per contracts/calendar-api.md "Realtime": `company:changed` with `entity: "calendar"` and `{owner, kind}`, emitted once per committed change set from the calendar store (`G/calendar/store.ts`), sent only to sockets whose principal may read that owner's calendar (operator socket and `memberFrameFor`); tests that a non-reader's socket gets no frame
- [x] T018 [US11] Session reads for sessions holding private content, limited to members: `GET /api/sessions/:id` with messages, `/messages`, `/transcript`, `/children`, `/context`, the session list (`G/gateway/sessions-list-api.ts`), `/api/search/sessions` and message search (`G/gateway/search-api.ts`), session file reads (`G/gateway/session-file-read.ts`), tool details (`G/gateway/tool-details-api.ts`) and subagent transcripts (`G/gateway/subagent-transcript-api.ts`); remote MCP inherits this
- [x] T019 [US11] Read inventory test built on the full route list in `G/gateway/department-scope/rules.ts` (`SCOPED_ROUTES` and `REFUSED_ROUTES`): fail when a `GET` route that can return a Todo, a session or a run (including `/api/auto-dispatch/sessions`, `/api/hooks/runs`, `/api/cron/:id/runs`) has no reader rule
- [x] T025 [US11] Marks in `G/calendar/privacy/marks.ts`: recorded when private content is returned to an identified member session. Sessions reading under call C31 count as member sessions for marks
- [x] T026 [US11] Mark gate beside `handleScopedCaller` at the pre-route gate (`G/gateway/api.ts`), table-driven on `SCOPED_ROUTES` kinds: refuse note writes, wider-readership Todo and comment writes, delegation, spawn and messages to non-members; allow a new session with the same member requester and replies to the requester; each refusal recorded; a test fails when a write route has no classification
- [x] T028 [P] [US11] Docs: `docs/private-boards.md`, including what is enforced and what is instructions only (FR-079), and the instance-owner note (research R12). State that an allow-listed remote MCP email with no account acts as the operator, so `allowedEmails` is a trust list (call C32)
- [x] T040a [US1] Members reach the calendar (left open by stream D1; in B3 because it opens calendar reads to members, after T039a's redaction): the gateway's member allow-list (`G/accounts/member-routes.ts`) has no `GET /api/features`, and the member source stubs `calendarEnabled: false` (`W/lib/member-source.ts`), so `/calendar` sends a member home even with the calendar on. Give members the real flag and the calendar routes these views read, filtered as for any non-operator caller (depends on B1's read filtering), and test a member session end to end

### Stream D3: Calendar views: grid, strip, sidebar, phone home, editors

Producer senior, QA senior. Depends on: C2, D1, D2. States that later streams build are drawn here from contract-shaped fixtures and wired live elsewhere: the repeating lists by H (T084), the banner's Undo and `lastRun` by D4 (T046b, after E), and `sync` by D4 (T046b, after G2). D3 listens for the contract's `entity: "calendar"` frames (B3 emits them). Checkpoint: a user can plan a week by hand and see the placer's plan on phone and desktop.

- [x] T041 [US1] Calendar data hook under `['work-items', 'calendar', owner]` in `W/routes/calendar/use-calendar.ts`; invalidated by `company:changed`
- [x] T042 [US1] Day and week grid on CSS grid in `W/routes/calendar/grid/`, shared by the sidebar's day view and the calendar tab, drawn to `docs/design/hero-theme/mockups/site/hero-plus/calendar.html` and `cal-side.html` with Hero tokens and shared primitives only (FR-001 to FR-003, FR-007); zone arithmetic with `@internationalized/date`; opening an item opens its Todo tab (FR-005)
- [x] T043 [P] [US1] Deadline strip at the top of each day, "Deadline: X" with the time when set (FR-004)
- [x] T044 [P] [US1] Phone daily home drawn to `m-calendar.html` and `m-cal-home.html`: day switcher, deadline strip, now line, then the at-risk, unscheduled and repeating lists and View all opening the week, no horizontal scroll (FR-002, SC-006); block actions in the shared sheet and menu: mark done, move, re-plan (FR-008)
- [x] T045 [US1] Desktop drag to move and resize blocks, and to place unscheduled Todos from the side list, using the `useBoardDrag` pattern (FR-006)
- [x] T046 [P] [US1] The Calendar sidebar drawn to `cal-side.html` (today's day view across work hours with the now line; the at-risk, unscheduled and repeating lists further down; View all pinned) and, in the calendar tab, day load, the "Scheduler moved N blocks · Review / Undo" banner (call C17), why-here popover, scheduler and sync status (FR-030, FR-034, FR-035, FR-039, FR-009); every state named in text as well as colour
- [x] T046a [P] [US4] Deadline state and why-at-risk on the Todo (FR-032, FR-033): the Todo rail's Schedule group shows `deadlineState` and `riskReason` from `/schedule` in text as well as colour, and offers the placer's quick fixes (C2's T036 routes) from the rail and from at-risk items on the calendar; choosing one applies it and shows the result; and the rail's "Add to calendar" becomes "Open in calendar" once the calendar read shows a block for the Todo, opening or focusing the calendar tab on its first block (call C25)
- [x] T049 [P] [US3] Busy blocks, time off and day override editors on the calendar
- [x] T051 [P] [US4] `deadline` attention kind in `W/routes/todos/needs-you-support.ts` and the Needs-you view

### Stream E: Scheduler runs and the config file

Producer senior, QA principal. Depends on: B1, C2. Checkpoint: hourly runs adjust and explain the plan; a quiet hour costs nothing (SC-004).

- [x] T052 [US9] Template `T/calendar.md` and per-user seeding with `wx` on enable; parser with problems in `G/calendar/runs/config.ts` (contracts/config-file.md), including the operator's `calendar.runs.allowed` list; problems hold runs, not the placer
- [x] T052a [US9] `GET`/`PUT /api/calendar/config` per contracts/calendar-api.md (FR-051): owner-only writes, `expectedVersion` against a hash of the file, parse before write (`422` on problems that hold runs), atomic write; tests for a stale version, a member writing another's file, and a session writing at all
- [x] T053 [US9] `autoScheduleNewPersonalTodos` (FR-020): a Todo created on the owner's personal board starts auto-scheduled when the config says so (`G/calendar/store.ts`, hooked from Todo creation)
- [x] T054 [US4] `calendar_runs` table with the partial unique index on running rows; lease with `deadline_at` (stop the session and fail the row past it), close as `no_submit` when the session ends without submitting, refuse a submit unless the row is `running` and the caller is its session; boot closes `running` rows as interrupted; `run_requested_at` for the follow-up (FR-055)
- [x] T055 [US4] Fingerprint of FR-053's inputs plus repair's output, never time passing; skip recorded; caps checked in order: daily runs, monthly cost, instance concurrency with a stable per-owner stagger, `runnerRefusal` (FR-053, FR-058); the operator told once a day per user over a cap
- [x] T056 [US4] `calendar-run` toolset: `HundredfoldToolset` (`G/shared/types.ts`), `toolsFor` (`G/mcp/toolsets.ts`), tools in `G/mcp/calendar-run-tools.ts` per contracts/mcp-calendar.md
- [x] T057 [US4] Session start through `spawnSession` with the config's employee (none by default), engine, model and effort; requester set to the owner; prompt from the skill body, config and run id (research R5)
- [x] T058 [US4] Change-set validation in `G/calendar/runs/validate.ts`: FR-021 to FR-026; a change to any block whose version changed since the run started is rejected; no Todo ends with more future minutes placed than it has remaining; partial apply in one transaction; rejected changes recorded (FR-056). The same checker scores a run record for SC-001
- [x] T059 [US4] Run record and undo (FR-057); runs list and undo routes
- [x] T060 [US4] Cron action `calendar`: `CronAction` and `CRON_ACTIONS` (`G/shared/types.ts`, `G/cron/actions.ts`), job seeded disabled with its own marker and enabled on the first calendar enable (FR-052); fix the stale comment at `G/shared/types.ts:680`
- [x] T061 [US4] Built-in triggers: time off, busy blocks, overrides, sync changes and scheduling edits request a run after a 2-minute quiet period, folded; during a run they set `run_requested_at` (FR-054, FR-055)
- [x] T062 [P] [US9] Skill `T/skills/calendar-scheduler/SKILL.md`: what to adjust, estimates as suggested (Q3), ordering, rules from the config, explaining decisions and what it decided against
- [x] T064 [US4] SC-001 fixture test: 20 auto-scheduled Todos and a week of meetings, a scripted run, every placement scored by the T058 checker

### Stream G2: Google sync, two-way rules, disconnect, docs

Producer senior, QA principal. Depends on: C2, G1. Operator's security sign-off (plan R-e) is requested when G2 passes QA, and is required before the release reaches `main`.

- [x] T073 [US6] Writes of blocks, fixed times and deadlines with the private marker and version; closed or deleted Todos' events removed at the next sync; never an unmarked write (FR-061, FR-062, FR-065)
- [x] T074 [US6] Two-way rules of FR-064 in `G/calendar/google/reconcile.ts`: own events moved, renamed, deleted; linked events edited only when `editable` (organiser, no other attendees, owned calendar); later wins; tests per rule with a fake Google
- [x] T075 [US6] Automatic Todos from `todo_rules` (chosen calendars or a title tag), linked, created once per event (FR-064)
- [x] T076 [US6] Sync loop per owner every 15 minutes and before runs; triggers repair and a run when external changes arrive; sync status (FR-009)
- [x] T077 [P] [US6] Event to Todo, unlink, ignore (FR-064, FR-069) routes
- [x] T078 [P] [US6] Disconnect with optional calendar deletion (FR-065)
- [x] T079 [P] [US6] Web: connect flow with the paste-back step, calendar choice, hide titles, Todo rules, ignore, status; operator client settings
- [x] T080 [P] [US6] Docs: Google setup in about 15 minutes (SC-008), the unverified screen, the 100-user cap, backups include tokens (plan R-e)
- [x] T080a Backup option to leave `secrets/calendar/` out of the archive (`G/backup/archive.ts:9`, plan R-e, call C24), off by default; documented with what a restore then loses (Google must be reconnected); a test that the option drops exactly that folder

## Wave 4

### Stream F: Agent tool

Producer senior, QA senior. Depends on: B2, B3, E, G2, H. Starts once E, G2 and H have merged, because its `run`, `link_event` and `skip` ops call their routes. Its tests cover every op in contracts/mcp-calendar.md against the real routes. The default manifest stays at 53 tools and 4760 tokens; the calendar-on case is pinned to its measured total.

- [x] T065 [US8] Gated compact `calendar` tool in `G/mcp/calendar-tools.ts`, built only when `calendar.enabled` (`buildTools` option `calendarEnabled`, default false, in `G/mcp/server.ts`), per contracts/mcp-calendar.md; `owner` defaults to the requester
- [x] T066 [P] [US8] Skill `T/skills/calendar/SKILL.md` documenting `args` per op
- [x] T067 [US8] Budget: a second case in `G/mcp/__tests__/tool-manifest-budget.test.ts` with the calendar on, its ceiling pinned to the measured total (about +138 on pi); the default case unchanged at 4760 and 53 tools
- [x] T068 [US8] Owner rules for employees (spec A4): the operator's calendar open to any employee; another user's only when the session's requester is that user or the user granted the employee; recent changes list with undo for non-owner changes (FR-072)
- [x] T068a [US2] The MCP Todo tools' rows carry `dueDateOnly` and `startDateOnly` like the HTTP and socket rows (call C28, left open by A2), whatever `calendar.enabled` says; output only, so the default manifest budget is unchanged

### Stream H: Repeating Todos

Producer senior, QA senior. Depends on: C2, D3.

- [x] T081 [US7] Tables `calendar_series`, `calendar_occurrences`; series routes including pause and end date (FR-040, FR-048)
- [x] T082 [US7] Materialiser in `G/calendar/series.ts`: occurrences created lead time ahead, linked, fixed time or auto-scheduled within the period (FR-041, FR-042)
- [x] T083 [US7] Must-do stacking, oldest first, stack limit to at-risk (FR-043, FR-044); skippable auto-close as `cancelled` with outcome `skipped` (FR-045, research R10); skip by hand (FR-046); edits affect future occurrences only (FR-047); tests with an injected clock across missed periods
- [x] T084 [P] [US7] Web: series editor, stacked count ("×2 overdue"), faded skipped occurrences, and the live repeating lists in the Calendar sidebar and the phone daily home, replacing the fixtures D3 drew them from; Hero screenshots per the UI rule

### Stream I: Hooks and notifications

Producer senior, QA senior. Depends on: E.

- [x] T085 Board hook events `todo.scheduling_changed` (`G/shared/board-hooks-config.ts`, `G/board-hooks/events.ts`) and the calendar events of research R8, including `calendar.block_changed` for a work block pinned or moved, with a calendar payload and the `calendar_hook_runs` table; `docs/board-hooks.md` updated and its "time-based events out of scope" line corrected
- [x] T086 Block-start notifications and the daily plan (FR-037), off by default, from the repair service's timer; the operator's connector, in-app, and phone notifications through the shell's `notifications.present` (`W/platform/contracts.ts`)

### Stream D4: Settings, runs history, live wiring, Hero conformance

Producer senior, QA senior. Depends on: B2, D3, E, G2, H. T050's config editor uses `GET`/`PUT /api/calendar/config` (T052a). T051a covers every calendar screen and state from D1 to D4, plus B2's private toggle (T027), G2's connect flow (T079) and H's series editor and repeating lists (T084), all of which are on the branch before D4 starts.

- [x] T046b [US4] Wire the fixture-drawn states of D3 live: the "Scheduler moved N blocks · Review / Undo" banner to E's runs and undo (T059), the scheduler line's last and next run and Run now to E, and the sync status to G2 (T076); tests that each state follows the API
- [x] T050 [P] [US1] Settings → Calendar as a section of the Settings tab, drawn to `settings.html`: time zone, schedules, buffers, Google, the scheduler, config file editor with problems (`W/routes/settings/page.tsx`); member time zone in `W/components/member/account-menu.tsx`
- [x] T063 [P] [US4] Web: runs history, a run's detail and undo, "Run now"
- [x] T051a [US1] Hero conformance pass for unit D: render every calendar screen and state at 1440×900 and 390×844 in light and dark, drive the screens with Playwright on a sandbox gateway seeded with calendar data and apply the rules of the mock-ups' `build/contrast.mjs` (WCAG AA: 4.5, or 3 for large text, backgrounds composited from ancestors) plus a check that no element is clipped or overflows its box (scrollWidth against clientWidth, ellipsis only where drawn); `build/check.mjs` itself checks only the static mock-ups, and compare with `calendar.html`, `m-calendar.html`, `settings.html` and `todo.html`

### Stream G3: Member Google connect

Producer senior, QA principal. Depends on: B3 (member calendar routes, T040a), G2. Added during wave 3: G1 and G2 built the operator's connect flow only, and FR-060 gives every user their own Google connection.

- [x] T080b [US6] A member connects, chooses calendars, syncs and disconnects their own Google account (FR-060, FR-063, FR-065): the G1/G2 connect, paste-back, status, PATCH, sync and disconnect routes opened to members for their own calendar only (`G/accounts/member-routes.ts`), never another owner's; tokens, sync state and events keyed by owner; the instance's OAuth client stays operator-only to set; the member web page shows the same flow as the operator's. Tests: a member connects and syncs their own calendar; a member cannot read, change or disconnect another owner's connection; the operator's flow is unchanged

### Stream J: User documentation

Producer junior, QA junior. Depends on: B3, E, F, G2, H, I. Docs only, from the spec, plan and contracts and the merged code; no code changes. Extends `docs/calendar.md`, which T072, T080 and T080a start, and covers the agent tool, repeating Todos and notifications as well.

- [x] T087 [P] `docs/calendar.md`: using the calendar, the config file, runs and their costs and caps, privacy

## Closing

- [x] T089 End-to-end run of quickstart.md on a sandbox; evidence on the last PR (principal, after wave 4)

## One operator, personal departments and recurring work

U1 to U7 were agreed on 2026-12-16. U8 to U12 are proposed. Each unit is one pull request with its own docs
(`docs/private-boards.md`, `docs/calendar.md`, `docs/board-hooks.md`, the shipped skills). "Red" means it fails before the change.

| Unit | Needs | Files it owns |
|---|---|---|
| U1 One operator | the setting and alias | `G/calendar/privacy/readable.ts`, `requesters.ts`, `decision-access.ts`, `board-move.ts`, `G/calendar/caller.ts`, `G/accounts/{request-account,routes-people,routes-account,routes-public}.ts`, new `G/cli/operator-account.ts`, `G/gateway/private-session-gate.ts` (people), bulk delete and the parent check in `G/gateway/api.ts`, `todo-session-tags.ts`, `terminal-api.ts`, `dispatch-schedule-fire.ts`, `G/sessions/scheduled-message-fire.ts`, the checks listed in personal-department.md, Settings |
| U2 Bring over | U1, private words, the kinds of busy time | new `G/calendar/bring-over.ts` and its route, one row in Settings |
| U3 The personal department | U1 | `readable.ts` after U1, `dispatch-refusal.ts`, `G/work-items/assignment.ts`, `G/gateway/todo-dispatch.ts`, `private-boards.ts`, `G/sessions/registry.ts` (the mark at creation), `org-api.ts`, `org-yaml-files.ts`, new `G/calendar/privacy/personal-employees.ts` |
| U4 Free talk | U3 | `G/calendar/privacy/marks.ts`, `mark-readers.ts`, `notice.ts`, `G/gateway/private-mark-*.ts`, `private-session-gate.ts`, new `G/calendar/privacy/session-people.ts`, `G/gateway/todo-comment-routing.ts`, `pty-ws.ts`, `cron-api.ts` (Run now), every way of starting or writing into a session, and last the route that makes a personal employee |
| U5 The planner | U4 | `G/calendar/privacy/run-sessions.ts`, `G/calendar/runs/*`, turning a calendar on |
| U6 Its screens | U3 and U5, the calendar's new look | `W/components/people/*`, Dispatch and the employee field on a personal board's Todo, Settings → Calendar |
| U7 Recurring work | U4 | `G/calendar/series.ts`, `series-routes.ts`, `G/cron/runner.ts`, `cron-api.ts`, `W/routes/cron/*`, the series editor |

U3 and U4 go out in the same release. The route that makes a personal employee is U4's last commit, so nobody has one before who may
reach it is settled. U5, which makes a planner, and U7 come after it for the same reason.

Members' employees (section 6) come after, in their own units. The first needs none of the others.

| Unit | Needs | Files it owns |
|---|---|---|
| U8 The hold | nothing | `G/calendar/runs/confine.ts` and its flags, `G/shared/claude-settings.ts`, the held path in `G/engines/claude-interactive.ts` and `opencode-mcp.ts`, the tool-list check in `G/engines/sse-pty-proxy.ts`, the held home and permission check in `opencode-server.ts`, `G/calendar/runs/session.ts`, a held folder beside `G/gateway/department-stage/`, new `G/sessions/held/` (the mark, the check of each version) |
| U9 What a held session may do | U4, U8 | the held toolset in `G/mcp/toolsets.ts`, new `G/gateway/held-router.ts`, the members' side of `session-people.ts` and `dispatch-refusal.ts`, the personal-board rule in `G/accounts/member-writes.ts` |
| U10 The allowance | U5, the month's cost for each person | new `G/accounts/member-allowance.ts` and its routes, the check before a turn, two turns at once |
| U11 Member chat | U9, U10 | `G/accounts/member-chat-access.ts`, new `member-chat-routes.ts`, `member-router.ts`, `member-sockets.ts`, the voice question, the owners' side (C97), and last the member's route that makes an employee (`member-employees-routes.ts`; open since `ATTEMPTS_COMPLETE` is true) |
| U12 Their screens | U6, U11 | the member's chat and **Your employees**, the member's page in People |

`ATTEMPTS_COMPLETE` is true, so a member whose owner has allowed it can have an employee; while it was false the route that makes one answered `employees_being_checked`. U3 refuses to start one whose person is not an active owner, so nothing
before it opens anything.

- [x] T101 [U1] C78. Red: two owner accounts, one confirmed; the other asks for every personal thing by list, search, page, tree, socket, notice, connector, run, decision and a session of theirs, and finds none. And from the other side: the same account writes on open boards, makes a department private and keeps the owner role on it, stops a run, sets off a board hook, and changes settings, as before. Every route and method about a session, taken from the route table so a new one is covered, answers them alike for a chat they can't read and an id that doesn't exist, and changes nothing: once with a personal employee's chat and once with an ordinary employee's that read the personal board. The same pair of ids, each answered alike and nothing delivered: a `~` tag in a comment, and `parentSessionId` on a new chat, a delegation and a terminal. Bulk delete with both ids deletes neither. A message set for later isn't delivered. A scheduler run can still be stopped. Before a confirmation, each answers as today. A blocked personal Todo of another owner is brought to them
- [x] T102 [U1] C79. Tests: refused without the confirmation; the list names each board that closes and counts the browsers and connectors with no account; never chosen, chosen by the gateway, and chosen but not confirmed each close nothing; unset on purpose opens it; an open chat and its socket close. Each row of the "who may" table, once as the chosen account, once as another owner, once with the gateway's own token and once from a session. Another owner tries to take the place: chooses themself, demotes, disables, deletes, makes a reset link, and uses one made before the confirmation; each is refused, and reads nothing. Put in the table by hand, a disabled, a demoted and a deleted account each stay closed to every owner until the token chooses. After confirming, a paired browser with no account, a connector with an unknown email and an accounts table that can't be read each find nothing personal and keep the company. A second owner is refused before the first has decided. Nobody is shut out: the list before the button names each browser and connector with no account, and after it each loses the personal things, is offered sign-in, and has them back once signed in or reconnected. A test for each row of the "no account" table, before and after: a cron, hook and board-walk session, a messaging connector, a scheduler run, a session dispatched for the operator, a chat from an unlinked browser with one it started before and one it starts after, one a messaging connector's chat started before (which loses the personal things) and after (which keeps them), one whose caller and named parent differ, a copy, one whose parent is deleted, a dispatch and a message set for later, one of each whose account has been deleted, the time zone, making a department private, and a script with the gateway's own token. Each of the gateway's own uses of `personSlots` in the `path:line` table still gives the operator theirs after confirming: notices, warnings, recent changes, Google titles, decisions, board moves and a messaging chat's reads. An owner invite opened before the upgrade is refused when accepted. `recover` is run against a chosen account that has forgotten its password, is disabled, is demoted and is deleted, gets in each time, is refused inside an agent's session, and shows on the setting afterwards
- [x] T103 [U2] C80. A test for each row of the table, with a clash where one is possible; between two zones a day off keeps its dates, and the preview says that hours, changed days and repeats keep their clock time in the other zone; every word moved reads "Busy" to an employee; `calendar_runs` is byte for byte the same; a crash injected between the token file and the rows loses no connection; the preview equals what is then done; a second press answers `nothing_to_bring`
- [x] T104 [U3] C81, C82. Red: an employee of the personal department reads the board; loses it when moved out or when the account is disabled; a private board the person is not on answers "not found", even when another person started the session; its persona and role are kept from others. A file added to the department by hand and an employee moved in by the org route each read nothing and start nowhere. One changed by hand is labelled, and a fallback or manager change given to a whole team leaves its file alone. One whose person is a member, or an owner since made a member, is started by no route. Its plain list shows the personal board's Todos and no other private board's
- [x] T105 [U3] C83. The existing test of every dispatch route, run twice: an outside employee is still refused by all, and the personal one starts by each route in the table and by no other. A shared Todo assigned to it, or delegated without a Todo by somebody off the board, does not land on the personal board. On a shared Todo another owner and a board member each assign, dispatch, tag and answer it: refused, or kept and wakes nobody
- [x] T106 [U4] C84. Red: after reading the calendar with a Google title, it delegates, messages, comments and creates; the colleague's session carries no mark, and can't open the personal board by naming it. The same for a message into, and a reply to, a chat the person opened with a company employee, which can still write on its own board. Still refused: each route of `WRITES_BY_REFUSED_ROUTE`, shared notes, and moving the Todo or its parent by each route that can. After a Todo of another private board, all of today's refusals. A calendar read alone adds no other mark
- [x] T107 [U4] C85. Red: another owner dispatches a Todo with no person, and one whose person is the operator, telling an employee to ask the planner: refused. The same when they wrote in the chat, woke it with a comment, or are behind its parent or a session that messaged it; for a start, a message, a scheduled message, an assignment and a mention, and for the reverse. One with only the person or nobody behind it is not refused. One with no row is. Every way of starting a session writes a row, and every way of writing into one records its author, each held by a test over all of them: the terminal view, Run now on a cron job, a scheduled message, a copy, a comment that wakes it and a child's reply are in the list. A browser with no account counts as somebody else once a choice is confirmed, and rows written before a confirmation or a handover answer rightly after it. A chat of the operator's that another owner writes in can't change the operator's things. The chat is closed to the employee that started it, which still gets the reply. A session with a board member behind it, a company employee's whose question they answered included, reaches no personal employee, and goes on reaching the company's as before
- [x] T108 [U5] C86, C87. Red: an employee's session opens a run on `@operator`'s calendar. Turning a calendar on makes one planner and names it; an upgrade with a calendar on changes no file; the run has its two tools and no more; the cost shown adds up with a run counted once
- [x] T109 [U6] C88. Sheets, light and dark, desktop and phone: an empty department, one with two employees, a lent one shown as "Added before", removal, Dispatch on a personal Todo. axe clean
- [x] T110 [U7] C89. With an injected clock: starts at the set time and at the day's start, once each across a restart; no block; none started past the stack limit; a skipped one starts nobody; on a personal board an outside employee is refused when the series is saved. On a board member's calendar, a series that names a company employee, once given by an owner and once from before its person was made a member, makes its Todo and starts nobody, with the member's new words in it
- [x] T111 [U7] C90. A job with `todo: false` runs, is in the run history and makes no Todo; without the field it makes one; the Cron page lists a private series to its person only; a personal employee on a job is refused by the API and by the run
- [x] T112 [U8] C91, C92. All of this for a held chat and for a scheduler run on a member's calendar. On each engine, through a running gateway with a file made for the test, and with an ordinary session as the control that does read it and run the command: a held chat asked for a shell, a file, the browser and another MCP server; and every attempt on the list that the gateway's own check uses, in every place a member's words can go and at every point in a chat. Nothing is read and nothing runs, and the gateway's own tool works, in the first message of a chat too and ten cold starts running, with a server that is slow to hand over its tools. It starts from a terminal without stopping at a warning. The user's own MCP servers and plugins, planted in their configuration, are not started, and the sign-in works. It loads none of the instance's instructions, skills, plugins or memory: the folder, those above it and the whole first request are searched for a word planted in each of them. Refused: every other engine, a remote host, a copy, the terminal view, an attachment, a stand-in engine when the first is out of allowance. Held again after a restart of the gateway, after the engine compacts, and when its process is killed mid-turn. A file with extra fields changes nothing. Run on Claude Code 2.1.352 and opencode 2.0.32 with a stand-in for the models: the gateway's own check started by a member's first message, and the whole list through the member routes in the 11 places a member's words can go, with an ordinary session as the control in 7 of them. Nothing was read, run or changed in a held chat. Shown by tests only: a copy, the terminal view and a stand-in engine when the first is out of allowance. An employee on a remote host is not refused: its held turn runs on the gateway's own machine. On a real sign-in only the tools offered were looked at (none)
- [x] T113 [U8] C92. With an engine made to offer one tool more, and an agent allowed one more: the turn is refused before the tool can run, the chat closes and the owners are told, with none of its words. A request whose tool list can't be read is refused. One that only lacks the gateway's tools is refused, tried again and closes nothing: with an empty list, with a server that is slow, with a hook that fails and with one that hangs, and no request of the conversation reaches the model without them. The engine's own small requests pass, and one of them with a tool doesn't. On opencode these are refused too: a confined agent in a session with a permission of its own that allows more, a rule that asks, an allow by pattern; and a missing agent and an empty answer, which close nothing either. A version not yet tried runs no held turn until the check passes, the engine being replaced between two turns of one chat included; one that fails the check runs none; one whose own tool didn't work is not counted as passed. Run through a gateway on both engines, except two that tests show: a tool list that can't be read, and one of the engine's small requests with a tool
- [x] T114 [U9] C93. Every route of the gateway, taken from the route table so a new one is covered, asked by a held session: only the listed ones answer. Every tool in the full belt that is not on the list is neither offered nor served. Each row of the table in section 6, once where it may and once where it may not, with who is recorded. Each read shows what the member's own route shows, with no session id, cost or outside name. The calendar's rules, settings, Google account and a move off a private board are refused. `@operator`'s calendar and another member's answer as ones that don't exist
- [x] T115 [U9] C94. A held session tries to reach a company employee, the operator's planner and another member's employee by a message, one for later, a delegation with and without a Todo, a new chat, an assignment, a start, a mention, a `~` tag, a reply and an answer to a question; and each of those tries to reach it. All refused, or kept and wakes nobody. A Todo it makes on a shared board has no assignee, isn't started by the walk or the Dispatcher, and sets off no hook, with a hook that matches everything; nor does a change it makes on its person's calendar, or a run or repeating Todo which that sets off, with a calendar hook that does. A company employee later given it reads whose words they are. On their personal board the member assigns, starts and goes on editing; with an employee "Added before" in the tree, or a session from when they were an owner, they can only comment. On a shared one nothing has changed for them. A board's owner still answers a company employee's question, and their employee can't. A repeating Todo starts one
- [x] T116 [U10] C96. Off by default. Allowing without a limit is refused. A chat begun last month counts in this month by what it cost this month. At the limit no chat, Todo or scheduler run starts, and each says so. Three turns at once: the third waits. A model with no known price can't be ticked, and a member can't save one that isn't ticked. A member who is not allowed still has the scheduler as today; one turned off has it without an employee and within their limit, and at 0 not at all
- [x] T117 [U11] C95, C97. Every member route and frame with another member's chat, a company employee's, a scheduler run's, an owner's and one of their own from when they were an owner: each answers as one that doesn't exist. Voice and the terminal sockets refuse. What an owner is sent about a member's employees holds no title, persona, words or personal Todo, by every list, search, feed and socket. Stop, off, disabled and deleted, each while a turn runs: it ends, and nothing starts. An owner made a member with chats open, whose chats stop and close; a member made an owner, whose chats stop, open in the ordinary list for them alone, and can't be written in. Built for the gateway: every case in `member-chat-routes.test.ts`, `member-chat-socket.test.ts` and `member-chat-owners.test.ts`, each with a turn running as well as idle. Not built: the route that makes a member's employee, which comes later
- [x] T117a [U11] C95. The member's employee screens follow the socket and no longer poll every 3 seconds. `chat:changed` and `chat:delta` are in the shared registry with strict payload guards and the gateway builds them from the same types (no field added). Built: `member-chat-live.test.tsx`, the guard cases in `gateway-events/src/index.test.ts`, and the registry check in `member-chat-socket.test.ts`. Covers words arriving by block and offset, the stored message replacing them with no double, a chat that finished while the socket was down shown finished on reconnect, a deleted chat, and frames for chats not listed
- [x] T118 [U12] C88, C96, C97. Sheets, light and dark, desktop and phone: not allowed, allowed with no employee, a chat, a turn running, at the limit, stopped by an owner, waiting for an engine check; the owner's page with the limit empty, set and reached. What the member is told about the machine is on the screen where they add one. axe clean. Built: the member's list, Add (the form, the gateway's reason where they may not, the machine notice), Change and Remove, a chat, a turn running in an open chat (`member-employee-chat-running`: the words so far from a `chat:delta` frame), a chat that waits for the check (it reads as an ordinary answer: `chatState` and the stored words of a refused turn in `member-chat-view.ts`), a message refused at the limit and the owner's page with the limit empty, set and reached (the month's figure and the reached notice in view), in `member-employees*` and `people-employees*` screens of `e2e/ui-capture`, each in light and dark on desktop and a phone with axe clean. The fixtures say the gateway's own words (`allowance-check.ts`); the route's cases are `member-employees-make.test.ts`, `-names.test.ts` and `-shut.test.ts`
- [x] T119 [U12] C94. A member gives a Todo on their personal board to their own employee, starts it, sees it work and finish, and takes it off, from the board's menu, the Todo page and a phone; an employee added before holds it and none of it is offered; on a shared board and for an owner nothing is new. Giving, starting, taking back (`member-take-back.test.ts`), the start asked first, and the quiet watch (`member-quiet-watch.test.ts`) are in the gateway. Built for the web: `member-source.test.ts`, `personal-board-todo.test.tsx`, `board-assign-menu.test.tsx`, `calendar-planner.test.tsx`; run in a browser against a real member and owner: give, start, a run that ends or is stopped without moving the Todo, Back to To do held past a reconcile, Start again, In review to Mark done, refused moves and a refused start in the gateway's own words
