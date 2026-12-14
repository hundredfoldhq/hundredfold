# Tasks: Calendar and Auto-Scheduling for Todos

Input: spec.md, plan.md, research.md, data-model.md, contracts/, quickstart.md.
`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`, `T/` = `packages/hundredfold/template/`.

## How the work ships

Each **ship unit** below is one pull request off `main` and one child Todo for the senior
developer. Units B (privacy), E (runs) and G (Google) are reviewed by principal QA; the
others by senior QA. The order is the dependency graph at the end. Tasks inside a unit are
ordered; `[P]` marks tasks that touch different files and can be done in parallel.

**Rules for every unit.**

- Re-verify the plan's `path:line` rows the unit touches before starting.
- Tests follow Principle VI: branching logic, time and boundary cases with injected clocks;
  red tests where the spec names one (SC-007, SC-009, SC-010); no snapshot tests.
- Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` and
  `node scripts/check-footguns.mjs --diff origin/main`.
- Every new table: DDL constant, `REQUIRED_TABLE_SQL`, `V2_ADDITIVE_TABLES`, a row-soundness
  check, and a frozen-shape test.
- Anything under `T/` changed: regenerate and check the instance migration bundle.
- UI follows the Hero design on `main` (spec FR-007, FR-007a; plan §7): Hero tokens and
  the shared primitives only (one dialog, popover, menu and tab system), every destination a
  tab, no raw colours, no `.glass-*` classes, states shown with text as well as colour.
  Each UI task attaches screenshots of every state at 1440×900 and 390×844, light and dark,
  next to the matching Hero mock-up, with zero AA contrast failures and nothing clipped.
- QA diffs every route the unit adds against contracts/calendar-api.md, endpoint by endpoint.
- Docs the change makes false are fixed in the same PR (Principle VIII).

| Unit | Content | User stories | QA |
|---|---|---|---|
| A | Foundations | setup, foundational | senior |
| B | Private boards | US11 | principal |
| C | Placer, rules, warnings | US3, US4 (placement), US5 | senior |
| D | Web calendar | US1, US2, and the UI of US3, US4, US5 | senior |
| E | Scheduler runs and config | US4 (runs), US9 | principal |
| F | Agent tool | US8 | senior |
| G | Google sync | US6 | principal |
| H | Repeating Todos | US7 | senior |
| I | Hooks and notifications | FR-037, FR-054 hooks | senior |

---

## Phase 1: Setup (unit A)

- [ ] T001 Create the module skeleton `G/calendar/` (`schema.ts`, `store.ts`, `time.ts`, `routes.ts`) and register the routes behind `calendar.enabled` in `G/gateway/api.ts`
- [ ] T002 [P] Add the instance keys of data-model.md "Configuration" to `G/shared/config-types.ts`, with problems validation in `G/shared/config.ts`; the client secret is matched by `isSensitiveConfigKey` (`G/gateway/config-payload.ts`) and withheld from children (`G/shared/child-env.ts`)
- [ ] T003 [P] Time helpers in `G/calendar/time.ts`: zone validation, start of day in a zone, date-only to instant range, offset-less local date-times read in a given zone, 5-minute grid rounding, working-day counting; tests across both daylight-saving changes

## Phase 2: Foundational (unit A)

- [ ] T004 Side tables `calendar_owners`, `todo_schedule`, `todo_time_precision`, `calendar_schedules` in `G/calendar/schema.ts`, registered in `G/work-items/migrate.ts`; frozen-shape tests and soundness checks
- [ ] T005 Date-only backfill (research R9) at boot with a state marker, in `G/calendar/backfill.ts`; test: picker-written values are flagged, typed times are not, a second boot does nothing
- [ ] T006 Accept date-times without an offset (FR-011): widen `ISO_DATE_OR_INSTANT` and `readStartAtField` (`G/gateway/work-item-query.ts`) and the inline `dueAt` parse in `G/gateway/api.ts` to read them in the caller's zone; `PATCH /api/work-items/:id` gains `dueDateOnly`/`startDateOnly`
- [ ] T007 `GET`/`PATCH /api/work-items/:id/schedule` per contracts/calendar-api.md, with `expectedVersion`, authority as content fields (`G/gateway/todo-edit-authority.ts`) and the collaborator rule for members (`G/accounts/member-input.ts`, research R11); emits `metadata_edited` with the scheduling fields through `appendWorkItemEvent`
- [ ] T008 `GET`/`PATCH /api/calendar/settings`: enabling seeds the owner row and the two default schedules and sets the zone
- [ ] T009 Calendar range read `GET /api/calendar` returning schedules, overrides, deadlines (via `idx_work_items_due`) and Todos with remaining minutes; blocks and busy arrive in later units
- [ ] T010 [P] Per-user time zone in the account routes (`G/accounts/routes-account.ts`) backed by `calendar_owners.time_zone`, with the operator-without-user fallback to `@operator`

**Checkpoint A**: scheduling fields and dates with times round-trip through the API.

---

## Phase 3: User Story 11 - Private boards (unit B, P1)

Independent test: spec story 11 and SC-010.

- [ ] T011 [US11] Tables `board_privacy`, `board_employee_grants`, `session_requesters`, `session_private_marks` in `G/accounts/privacy-schema.ts`, registered; soundness: a personal board is private
- [ ] T012 [US11] Session requesters (research R15) in `G/calendar/privacy/requesters.ts`: person-started sessions in the app; `@operator` for connector messages and connector voice calls; inherited with scope on spawn and delegation (`G/gateway/spawn-session.ts`, delegation route); the human assignee scoped to the Todo's board on dispatch (`G/gateway/todo-dispatch.ts`); the owner on calendar runs. Tests per source, including: a session dispatched for user B on a shared Todo gets 404 on B's personal-board Todo; a connector session reads the operator's personal Todo; a scoped employee's requester never widens its department scope
- [ ] T013 [US11] Membership and readable boards per caller in `G/calendar/privacy/readable.ts`: users through `todoAccess` (`G/accounts/member-access.ts`), employees through department and grants, sessions through employee or requester, the operator through membership (research R12); tests for each caller kind
- [ ] T014 [US11] `workItemWhere` (`G/work-items/store.ts`) gains a readable-boards clause, and for identified sessions only the "private boards only when named" default (people in the app keep seeing their private boards in lists, Needs-you and search); list, `?ids=`, `GET /api/work-items/trees`, Todo search, global search and FTS results pass through it (`G/gateway/api.ts`, `G/gateway/search-api.ts`, `G/search/todo-results.ts`)
- [ ] T015 [US11] Every `/api/work-items/:id/*` route, reads and writes (status, assign, PATCH, tree, comments, attachments, sessions, schedule), answers 404 to a non-reader; one guard before the per-Todo routes in `G/gateway/api.ts` and the route files outside it
- [ ] T016 [P] [US11] Relations through `visibleRelations` for every caller (`G/accounts/member-serialise.ts`, `G/gateway/work-item-payload.ts`)
- [ ] T017 [P] [US11] Socket feeds: operator broadcast filter beside the broadcast in `G/gateway/server.ts`, and `memberFrameFor` (`G/accounts/member-feed.ts`)
- [ ] T018 [US11] Session reads for sessions holding private content, limited to members: `GET /api/sessions/:id` with messages, `/messages`, `/transcript`, `/children`, `/context`, the session list (`G/gateway/sessions-list-api.ts`), `/api/search/sessions` and message search (`G/gateway/search-api.ts`), session file reads (`G/gateway/session-file-read.ts`), tool details (`G/gateway/tool-details-api.ts`) and subagent transcripts (`G/gateway/subagent-transcript-api.ts`); remote MCP inherits this
- [ ] T019 [US11] Read inventory test built on the full route list in `G/gateway/department-scope/rules.ts` (`SCOPED_ROUTES` and `REFUSED_ROUTES`): fail when a `GET` route that can return a Todo, a session or a run (including `/api/auto-dispatch/sessions`, `/api/hooks/runs`, `/api/cron/:id/runs`) has no reader rule
- [ ] T020 [US11] Personal boards and user boards: `GET /api/boards/personal` (created on first call via `ensureDepartmentRegistered` and a free prefix), `POST /api/boards` (private by default, the user its owner; call C16), `PATCH /api/departments/:slug {private, confirm}`, employee grants routes; personal boards refuse archive (`G/gateway/departments-api.ts`) and invites (`G/accounts/routes-boards.ts`) with `409 personal_board`
- [ ] T021 [US11] Board-change rule: department move (`G/gateway/work-item-department-move-api.ts`) and reparent (`G/gateway/work-item-reparent-api.ts`) off a private board to one with other readers need the owner and `confirm`; onto a personal board, only its owner; tests for a reparent under a shared root
- [ ] T022 [US11] Dispatch refusals for personal boards at `preSpawnRefusal` (`G/gateway/todo-dispatch.ts`), `noAutoStartReason` (`G/board-walk/board.ts`), delegation to an existing Todo (`G/gateway/api.ts`), `wakeOnTodo` (`G/gateway/todo-employee-session.ts`), capture-landing (`G/gateway/todo-capture-api.ts`) and hook dispatch (`G/board-hooks/dispatcher.ts`); non-member dispatch refused on other private boards; red test per route (SC-009)
- [ ] T023 [US11] Board walk digest and tick log exclude private boards (`listOpenTodos` in `G/board-walk/board.ts`, `G/board-walk/store.ts`); hook payloads and the hook run log carry no private titles for non-member hooks
- [ ] T024 [US11] Private-board notice (FR-077) added by the gateway to `skillsPromptPrefix` (`G/work-items/dispatch-config.ts`), hook spawns (`G/board-hooks/actions.ts`), delegation briefs, and every response carrying private content (single Todo, named lists, comments), so every Todo tool's result starts with it
- [ ] T025 [US11] Marks in `G/calendar/privacy/marks.ts`: recorded when private content is returned to an identified member session
- [ ] T026 [US11] Mark gate beside `handleScopedCaller` at the pre-route gate (`G/gateway/api.ts`), table-driven on `SCOPED_ROUTES` kinds: refuse note writes, wider-readership Todo and comment writes, delegation, spawn and messages to non-members; allow a new session with the same member requester and replies to the requester; each refusal recorded; a test fails when a write route has no classification
- [ ] T027 [P] [US11] Web: private toggle with confirmation, lock badge, personal board listed apart in the board switcher, "new board" for users (`W/routes/todos/`)
- [ ] T028 [P] [US11] Docs: `docs/private-boards.md`, including what is enforced and what is instructions only (FR-079), and the instance-owner note (research R12)

**Checkpoint B**: SC-009 and SC-010 red tests pass; the read inventory test is green.

---

## Phase 4: User Stories 3, 4 and 5 - placement (unit C, P1)

Independent test: quickstart §2.

- [ ] T029 [US3] Tables `calendar_day_overrides`, `calendar_busy_blocks`, `calendar_work_blocks`, `calendar_deadline_states`, `calendar_changes`; store functions in `G/calendar/store.ts`; every write records a change (FR-072)
- [ ] T030 [P] [US3] Busy, time-off, override and schedule routes per contracts/calendar-api.md in `G/calendar/routes.ts`
- [ ] T031 [P] [US4] Placer core in `G/calendar/placer/place.ts`: free-time computation from schedules, overrides, busy, external events (not ignored ones), pins and buffers (FR-021, FR-025, FR-029, FR-029a), including repeating busy blocks; tests on fixtures
- [ ] T032 [US4] Placer ordering and chunking (FR-015, FR-023, FR-024, FR-027, FR-038) in `G/calendar/placer/order.ts`; tests: hard deadline outside hours, no-chunks, final short remainder, daily cap spreading
- [ ] T033 [US4] Repair and replan modes (plan §2), freeze window (FR-026), pins never moved (FR-022, SC-007 red test), past blocks untouched (FR-031), a reason on every block (FR-039)
- [ ] T034 [US4] Deadline states from a replan dry run, never from repair's placement (plan §2); the at-risk list (FR-030), why at risk (FR-033), day load (FR-035) in `G/calendar/placer/risk.ts`; tests at each margin boundary and a test that a new urgent Todo behind valid blocks is not `will_miss` when a replan meets its deadline
- [ ] T035 [US4] Repair service in `G/calendar/repair-service.ts`: debounced per owner on every relevant change, a 5-minute sweep for time-based states; applies repair as a change set with block versions bumped; time off clears a day within 1 minute (SC-002)
- [ ] T036 [US4] Warnings (FR-033): attention items of kind `deadline`; the operator's connector through `notifyOperatorChannel` with the told-once marker released on failure; quick fixes as routes that apply and repair
- [ ] T037 [P] [US4] Re-plan from now (FR-036) and day-load defer (FR-035) routes
- [ ] T038 [P] [US5] Progress: `doneMin` on blocks and `progressMin` on the Todo, remaining recomputed, done or closed Todos lose future blocks (FR-014, FR-028)
- [ ] T039 [P] [US4] Block routes (person-placed, move or resize pins, delete) and "what moved since seen" (FR-034)

**Checkpoint C**: the placer keeps a calendar valid with no session; SC-002 and SC-007 pass.

---

## Phase 5: User Stories 1 and 2 - the calendar on screen (unit D, P1)

Independent test: spec stories 1 and 2; quickstart §6.

- [ ] T040 [US1] Route, rail, section and tab: `PaneTabKind` gains `calendar` (`W/routes/chat/layout/tab-kind.ts`) with `CALENDAR_TAB_ID` beside `TODOS_TAB_ID` (`W/routes/chat/layout/core-tab-ids.ts`), so the full calendar is an ordinary titled doc tab, never collapsed to an icon (call C19); `calendarKind` in the tab registry (`W/components/shell/tabs/registry.ts`, after `todosKind`) so `/calendar` opens or focuses the one tab, with an open intent beside `TODOS_TAB_HREF` (`W/lib/todos-tab-entry.ts`) and its icon in `kindIcon`; `CALENDAR_SECTION` (`W/components/shell/shell-section.tsx`) makes the rail's Calendar item a section: the desktop rail draws it as `CalendarRailRow` after `ConsolesRailRow` (`W/components/pill-nav.tsx`), a button calling `shell.pick` (a link with the section state outside the workspace), never as a `NavItem` link, while the phone bar keeps the `/calendar` item; `useWorkspaceSection` and `toggleWorkspaceSidebar` (`W/routes/chat/use-workspace-section.ts`) and `useSidebarToggle` give the section its own fold, `W/routes/chat/sidebar-column.tsx` shows its sidebar, and `lastSidebarSection` remembers it but falls back to Chats when the calendar is off; `APP_ROUTES` (`W/lib/app-routes.ts`), `PAGE_ROUTE_ELEMENTS` (`W/components/shell/page-routes.tsx`), `BASE_NAV_ITEMS` (`W/lib/nav.ts`), member routes (`W/routes/member/member-routes.tsx`); `GET /api/features` (`G/gateway/api.ts`) returns `calendarEnabled` (`config.calendar.enabled === true`) and `useFeatures` (`W/hooks/use-features.ts`) carries it, false in its error fallback, per contracts/calendar-api.md "Feature flag"; `navigationFor` (`W/lib/nav.ts`) takes `calendarEnabled` beside `notesEnabled`: with it off the rail and phone bar are unchanged; with it on the rail gains Calendar and the phone bar is `/`, `/todos`, `/calendar`, More, with Notes (when on) in More. Tests cover all four combinations of the two switches, the route's key with the switch on, off and missing, and a failed feature read leaving the nav unchanged. Tests also cover: the rail item switches the sidebar and leaves the open tabs alone, and is not a link to `/calendar`; the rail's top toggle folds the Calendar sidebar; a remembered Calendar section opens on Chats after the switch is turned off; View all and `/calendar` open or focus one calendar tab; switching section keeps it open; an inactive calendar tab keeps its title. The Board/List switch is unchanged
- [ ] T041 [US1] Calendar data hook under `['work-items', 'calendar', owner]` in `W/routes/calendar/use-calendar.ts`; invalidated by `company:changed`
- [ ] T042 [US1] Day and week grid on CSS grid in `W/routes/calendar/grid/`, shared by the sidebar's day view and the calendar tab, drawn to `docs/design/hero-theme/mockups/site/hero-plus/calendar.html` and `cal-side.html` with Hero tokens and shared primitives only (FR-001 to FR-003, FR-007); zone arithmetic with `@internationalized/date`; opening an item opens its Todo tab (FR-005)
- [ ] T043 [P] [US1] Deadline strip at the top of each day, "Deadline: X" with the time when set (FR-004)
- [ ] T044 [P] [US1] Phone daily home drawn to `m-calendar.html` and `m-cal-home.html`: day switcher, deadline strip, now line, then the at-risk, unscheduled and repeating lists and View all opening the week, no horizontal scroll (FR-002, SC-006); block actions in the shared sheet and menu: mark done, move, re-plan (FR-008)
- [ ] T045 [US1] Desktop drag to move and resize blocks, and to place unscheduled Todos from the side list, using the `useBoardDrag` pattern (FR-006)
- [ ] T046 [P] [US1] The Calendar sidebar drawn to `cal-side.html` (today's day view across work hours with the now line; the at-risk, unscheduled and repeating lists further down; View all pinned) and, in the calendar tab, day load, the "Scheduler moved N blocks · Review / Undo" banner (call C17), why-here popover, scheduler and sync status (FR-030, FR-034, FR-035, FR-039, FR-009); every state named in text as well as colour
- [ ] T047 [US2] Date-or-time picker replacing the 12:00/00:00 UTC writes (`W/routes/todos/pickers/picker-contents.tsx`); `formatDue`, `formatDueLong`, `matchesDueFilter` in the user's zone (`W/routes/todos/board/card.tsx`, `W/routes/todos/task-page/rail-rows.tsx`, `W/lib/todos.ts`)
- [ ] T048 [US2] Scheduling fields in the Todo rail's Schedule group as drawn in `todo.html`: estimate (with suggested and default marks), progress, chunking, daily cap, schedule, deadline kind, fixed time, auto-schedule, Add to calendar (`W/routes/todos/task-page/`)
- [ ] T049 [P] [US3] Busy blocks, time off and day override editors on the calendar
- [ ] T050 [P] [US1] Settings → Calendar as a section of the Settings tab, drawn to `settings.html`: time zone, schedules, buffers, Google, the scheduler, config file editor with problems (`W/routes/settings/page.tsx`); member time zone in `W/components/member/account-menu.tsx`
- [ ] T051 [P] [US4] `deadline` attention kind in `W/routes/todos/needs-you-support.ts` and the Needs-you view

- [ ] T051a [US1] Hero conformance pass for unit D: render every calendar screen and state at 1440×900 and 390×844 in light and dark, drive the screens with Playwright on a sandbox gateway seeded with calendar data and apply the rules of the mock-ups' `build/contrast.mjs` (WCAG AA: 4.5, or 3 for large text, backgrounds composited from ancestors) plus a check that no element is clipped or overflows its box (scrollWidth against clientWidth, ellipsis only where drawn); `build/check.mjs` itself checks only the static mock-ups, and compare with `calendar.html`, `m-calendar.html`, `settings.html` and `todo.html`

**Checkpoint D**: a user can plan a week by hand and see the placer's plan on phone and desktop.

---

## Phase 6: User Stories 4 and 9 - scheduler runs and the config file (unit E, P1/P2)

Independent test: quickstart §3; spec story 9.

- [ ] T052 [US9] Template `T/calendar.md` and per-user seeding with `wx` on enable; parser with problems in `G/calendar/runs/config.ts` (contracts/config-file.md), including the operator's `calendar.runs.allowed` list; problems hold runs, not the placer
- [ ] T053 [US9] `autoScheduleNewPersonalTodos` (FR-020): a Todo created on the owner's personal board starts auto-scheduled when the config says so (`G/calendar/store.ts`, hooked from Todo creation)
- [ ] T054 [US4] `calendar_runs` table with the partial unique index on running rows; lease with `deadline_at` (stop the session and fail the row past it), close as `no_submit` when the session ends without submitting, refuse a submit unless the row is `running` and the caller is its session; boot closes `running` rows as interrupted; `run_requested_at` for the follow-up (FR-055)
- [ ] T055 [US4] Fingerprint of FR-053's inputs plus repair's output, never time passing; skip recorded; caps checked in order: daily runs, monthly cost, instance concurrency with a stable per-owner stagger, `runnerRefusal` (FR-053, FR-058); the operator told once a day per user over a cap
- [ ] T056 [US4] `calendar-run` toolset: `HundredfoldToolset` (`G/shared/types.ts`), `toolsFor` (`G/mcp/toolsets.ts`), tools in `G/mcp/calendar-run-tools.ts` per contracts/mcp-calendar.md
- [ ] T057 [US4] Session start through `spawnSession` with the config's employee (none by default), engine, model and effort; requester set to the owner; prompt from the skill body, config and run id (research R5)
- [ ] T058 [US4] Change-set validation in `G/calendar/runs/validate.ts`: FR-021 to FR-026; a change to any block whose version changed since the run started is rejected; no Todo ends with more future minutes placed than it has remaining; partial apply in one transaction; rejected changes recorded (FR-056). The same checker scores a run record for SC-001
- [ ] T059 [US4] Run record and undo (FR-057); runs list and undo routes
- [ ] T060 [US4] Cron action `calendar`: `CronAction` and `CRON_ACTIONS` (`G/shared/types.ts`, `G/cron/actions.ts`), job seeded disabled with its own marker and enabled on the first calendar enable (FR-052); fix the stale comment at `G/shared/types.ts:680`
- [ ] T061 [US4] Built-in triggers: time off, busy blocks, overrides, sync changes and scheduling edits request a run after a 2-minute quiet period, folded; during a run they set `run_requested_at` (FR-054, FR-055)
- [ ] T062 [P] [US9] Skill `T/skills/calendar-scheduler/SKILL.md`: what to adjust, estimates as suggested (Q3), ordering, rules from the config, explaining decisions and what it decided against
- [ ] T063 [P] [US4] Web: runs history, a run's detail and undo, "Run now"
- [ ] T064 [US4] SC-001 fixture test: 20 auto-scheduled Todos and a week of meetings, a scripted run, every placement scored by the T058 checker

**Checkpoint E**: hourly runs adjust and explain the plan; a quiet hour costs nothing (SC-004).

---

## Phase 7: User Story 8 - employees change the calendar (unit F, P2)

Independent test: spec story 8.

- [ ] T065 [US8] Gated compact `calendar` tool in `G/mcp/calendar-tools.ts`, built only when `calendar.enabled` (`buildTools` option `calendarEnabled`, default false, in `G/mcp/server.ts`), per contracts/mcp-calendar.md; `owner` defaults to the requester
- [ ] T066 [P] [US8] Skill `T/skills/calendar/SKILL.md` documenting `args` per op
- [ ] T067 [US8] Budget: a second case in `G/mcp/__tests__/tool-manifest-budget.test.ts` with the calendar on, its ceiling pinned to the measured total (about +138 on pi); the default case unchanged at 4760 and 53 tools
- [ ] T068 [US8] Owner rules for employees (spec A4): the operator's calendar open to any employee; another user's only when the session's requester is that user or the user granted the employee; recent changes list with undo for non-owner changes (FR-072)

---

## Phase 8: User Story 6 - Google (unit G, P1)

Independent test: quickstart §5. Security sign-off by the operator before this unit merges
(plan R-e).

- [ ] T069 [US6] Tables `calendar_connections`, `calendar_external_events`; token files under `secrets/calendar/` with mode 0600, never read by sessions (`G/shared/protected-home-entries.ts`)
- [ ] T070 [US6] OAuth with PKCE and paste-back in `G/calendar/google/oauth.ts`: start, finish, state and verifier kept 10 minutes; refresh with backoff; status `auth_expired` told once
- [ ] T071 [US6] REST client over `fetch` with fakeable transport in `G/calendar/google/client.ts`; dedicated calendar create, calendar list with ownership, incremental event reads with `syncToken` and full resync on 410
- [ ] T072 [US6] Scope check on a test account (research R7); record the final set in `docs/calendar.md`
- [ ] T073 [US6] Writes of blocks, fixed times and deadlines with the private marker and version; closed or deleted Todos' events removed at the next sync; never an unmarked write (FR-061, FR-062, FR-065)
- [ ] T074 [US6] Two-way rules of FR-064 in `G/calendar/google/reconcile.ts`: own events moved, renamed, deleted; linked events edited only when `editable` (organiser, no other attendees, owned calendar); later wins; tests per rule with a fake Google
- [ ] T075 [US6] Automatic Todos from `todo_rules` (chosen calendars or a title tag), linked, created once per event (FR-064)
- [ ] T076 [US6] Sync loop per owner every 15 minutes and before runs; triggers repair and a run when external changes arrive; sync status (FR-009)
- [ ] T077 [P] [US6] Event to Todo, unlink, ignore (FR-064, FR-069) routes
- [ ] T078 [P] [US6] Disconnect with optional calendar deletion (FR-065)
- [ ] T079 [P] [US6] Web: connect flow with the paste-back step, calendar choice, hide titles, Todo rules, ignore, status; operator client settings
- [ ] T080 [P] [US6] Docs: Google setup in about 15 minutes (SC-008), the unverified screen, the 100-user cap, backups include tokens (plan R-e)

---

## Phase 9: User Story 7 - repeating Todos (unit H, P1)

Independent test: spec story 7.

- [ ] T081 [US7] Tables `calendar_series`, `calendar_occurrences`; series routes including pause and end date (FR-040, FR-048)
- [ ] T082 [US7] Materialiser in `G/calendar/series.ts`: occurrences created lead time ahead, linked, fixed time or auto-scheduled within the period (FR-041, FR-042)
- [ ] T083 [US7] Must-do stacking, oldest first, stack limit to at-risk (FR-043, FR-044); skippable auto-close as `cancelled` with outcome `skipped` (FR-045, research R10); skip by hand (FR-046); edits affect future occurrences only (FR-047); tests with an injected clock across missed periods
- [ ] T084 [P] [US7] Web: series editor, stacked count, faded skipped occurrences

---

## Phase 10: Hooks and notifications (unit I)

- [ ] T085 Board hook events `todo.scheduling_changed` (`G/shared/board-hooks-config.ts`, `G/board-hooks/events.ts`) and the calendar events of research R8, including `calendar.block_changed` for a work block pinned or moved, with a calendar payload and the `calendar_hook_runs` table; `docs/board-hooks.md` updated and its "time-based events out of scope" line corrected
- [ ] T086 Block-start notifications and the daily plan (FR-037), off by default, from the repair service's timer; the operator's connector, in-app, and phone notifications through the shell's `notifications.present` (`W/platform/contracts.ts`)

---

## Phase 11: Polish

- [ ] T087 [P] `docs/calendar.md`: using the calendar, the config file, runs and their costs and caps, privacy
- [ ] T088 Performance check: placer repair under 50 ms for 200 Todos over 14 days; calendar read under 150 ms for a week
- [ ] T089 End-to-end run of quickstart.md on a sandbox; evidence on the last PR

## Dependencies

```text
A ──► B
A ──► C ──► D
        ├──► E ──► I
        ├──► F (also needs B)
        ├──► H
        └──► G (writes and reconcile: T073 onwards)
A ──► G (OAuth and client: T069 to T072)
```

After A: B, C and the OAuth and client half of G (T069 to T072) can be built in parallel.
The rest of G, and D, E, F and H, follow C. I follows E. Story 10 has no tasks in this
release.

## Parallel examples

- After A: one developer on B (privacy), one on C (placer), one on G's OAuth and client.
- Inside C: T030, T031 and T038 touch different files.
- Inside D: T043, T044, T046, T049, T050 and T051 are separate components.

## Implementation strategy

MVP for the operator: A, C, D and E give a working personal calendar with auto-scheduling
and no external sync. B ships before any user other than the operator turns a calendar on.
G is the next most valuable unit. H, F and I complete release 1.
