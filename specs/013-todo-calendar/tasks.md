# Tasks: Calendar and Auto-Scheduling for Todos

Input: spec.md, plan.md, research.md, data-model.md, contracts/, quickstart.md.
`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`, `T/` = `packages/hundredfold/template/`.

## How the work ships

Each **ship unit** below is one pull request off `main` and one child Todo for the senior
developer, reviewed by senior QA (principal QA for units B and G, which carry security
weight). The order is the dependency graph at the end. Tasks inside a unit are ordered;
`[P]` marks tasks that touch different files and can be done in parallel.

**Rules for every unit.**

- Re-verify the plan's `path:line` rows the unit touches before starting.
- Tests follow Principle VI: branching logic, time and boundary cases with injected clocks;
  red tests where the spec names one (SC-007, SC-009, SC-010); no snapshot tests.
- Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` and
  `node scripts/check-footguns.mjs --diff origin/main`.
- Every new table: DDL constant, `REQUIRED_TABLE_SQL`, `V2_ADDITIVE_TABLES`, a row-soundness
  check, and a frozen-shape test.
- Anything under `T/` changed: regenerate and check the instance migration bundle.
- UI tasks attach screenshots (light and dark, 390 px and 1440 px, each state) to the PR.
- QA diffs every route the unit adds against contracts/calendar-api.md, endpoint by endpoint.
- Docs the change makes false are fixed in the same PR (Principle VIII).

| Unit | Content | User stories |
|---|---|---|
| A | Foundations | setup, foundational |
| B | Private boards | US11 |
| C | Placer, rules, warnings | US3, US4 (placement), US5 |
| D | Web calendar | US1, US2, and the UI of US3, US4, US5 |
| E | Scheduler runs and config | US4 (runs), US9 |
| F | Agent tool | US8 |
| G | Google sync | US6 |
| H | Repeating Todos | US7 |
| I | Hooks and notifications | FR-037, FR-054 hooks |

---

## Phase 1: Setup (unit A)

- [ ] T001 Create the module skeleton `G/calendar/` (`schema.ts`, `store.ts`, `time.ts`, `routes.ts`) and register the routes behind `calendar.enabled` in `G/gateway/api.ts`
- [ ] T002 [P] Add `calendar.enabled`, `calendar.timeZone`, `calendar.maxRunsPerUserPerDay`, `calendar.google.clientId`, `calendar.google.clientSecret` to `G/shared/config-types.ts`, with problems validation in `G/shared/config.ts`; the secret is matched by `isSensitiveConfigKey` (`G/gateway/config-payload.ts`) and withheld from children (`G/shared/child-env.ts`)
- [ ] T003 [P] Time helpers in `G/calendar/time.ts`: zone validation, start of day in a zone, date-only to instant range, 5-minute grid rounding, working-day counting; tests across both daylight-saving changes

## Phase 2: Foundational (unit A)

- [ ] T004 Side tables `calendar_owners`, `todo_schedule`, `todo_time_precision` in `G/calendar/schema.ts`, registered in `G/work-items/migrate.ts`; frozen-shape tests and soundness checks
- [ ] T005 Date-only backfill (research R9) at boot with a state marker, in `G/calendar/backfill.ts`; test: picker-written values are flagged, typed times are not, a second boot does nothing
- [ ] T006 `PATCH /api/work-items/:id` accepts `dueDateOnly`/`startDateOnly`; date-only defaults when the value has no time part (`G/gateway/work-item-query.ts`, `G/gateway/api.ts`)
- [ ] T007 `GET`/`PATCH /api/work-items/:id/schedule` per contracts/calendar-api.md, with `expectedVersion`, authority as content fields (`G/gateway/todo-edit-authority.ts`) and the collaborator rule for members (`G/accounts/member-input.ts`, research R11); emits `metadata_edited` with the scheduling fields through `appendWorkItemEvent`
- [ ] T008 `GET`/`PATCH /api/calendar/settings`: enabling seeds the owner row and the two default schedules (`calendar_schedules` table, this task) and sets the zone
- [ ] T009 Calendar range read `GET /api/calendar` returning schedules, overrides, deadlines (via `idx_work_items_due`) and Todos with remaining minutes; blocks and busy arrive in later units
- [ ] T010 [P] Per-user time zone in the account routes (`G/accounts/routes-account.ts`) backed by `calendar_owners.time_zone`, with the operator-without-user fallback to `@operator`

**Checkpoint A**: scheduling fields and dates with times round-trip through the API; nothing visible yet.

---

## Phase 3: User Story 11 - Private boards (unit B, P1)

Independent test: spec story 11 and SC-010.

- [ ] T011 [US11] Tables `board_privacy`, `board_employee_grants`, `session_private_marks` in `G/accounts/privacy-schema.ts`, registered; soundness: a personal board is private
- [ ] T012 [US11] Readable boards per caller in `G/calendar/privacy/readable.ts`: members through `todoAccess` (`G/accounts/member-access.ts`), employees through department and grants, the operator through membership (research R12); tests for each caller kind
- [ ] T013 [US11] `workItemWhere` (`G/work-items/store.ts`) gains a readable-boards clause; list, `?ids=`, Todo search, global search and FTS results pass through it (`G/gateway/api.ts`, `G/gateway/search-api.ts`, `G/search/todo-results.ts`)
- [ ] T014 [P] [US11] Single-Todo, comments, attachments and linked-sessions routes refuse unreadable Todos with 404 (`G/gateway/api.ts` routes for `/api/work-items/:id`, `/comments`, `/attachments`, `/sessions`)
- [ ] T015 [P] [US11] Relations through `visibleRelations` for every caller (`G/accounts/member-serialise.ts`, `G/gateway/work-item-payload.ts`)
- [ ] T016 [P] [US11] Socket feeds: operator broadcast filter beside `G/gateway/server.ts` broadcast, and `memberFrameFor` (`G/accounts/member-feed.ts`)
- [ ] T017 [US11] Personal boards: `GET /api/boards/personal` creates on first call via `ensureDepartmentRegistered` and a free prefix; `PATCH /api/departments/:slug {private, confirm}`; employee grants routes (`G/accounts/routes-boards.ts`, `G/gateway/departments-api.ts`)
- [ ] T018 [US11] Dispatch refusals for personal boards at `preSpawnRefusal` (`G/gateway/todo-dispatch.ts`), `noAutoStartReason` (`G/board-walk/board.ts`), delegation to an existing Todo (`G/gateway/api.ts` delegation branch), `wakeOnTodo` (`G/gateway/todo-employee-session.ts`) and hook dispatch (`G/board-hooks/dispatcher.ts`); non-member dispatch refused for other private boards; red test per route (SC-009)
- [ ] T019 [US11] Board walk digest excludes private boards (`listOpenTodos`, `G/board-walk/board.ts`)
- [ ] T020 [US11] Private-board notice: `skillsPromptPrefix` (`G/work-items/dispatch-config.ts`), hook spawns (`G/board-hooks/actions.ts`) and delegation briefs carry it (FR-077)
- [ ] T021 [US11] Marks: record a mark when private content is returned to an identified session (Todo, list items, comments, attachments, briefs) in `G/calendar/privacy/marks.ts`
- [ ] T022 [US11] Mark gate beside `handleScopedCaller` at the pre-route gate (`G/gateway/api.ts`), table-driven on `SCOPED_ROUTES` kinds: refuse note writes, wider-readership Todo and comment writes, delegation, spawn and messages to non-members; each refusal recorded; a test fails when a write route has no classification
- [ ] T023 [US11] Marked sessions' transcript, messages, search and linked-session reads limited to members (`G/gateway/api.ts` session routes, `G/gateway/search-api.ts`)
- [ ] T024 [P] [US11] Web: private toggle on a board's settings, a lock badge, the personal board listed apart in the board switcher (`W/routes/todos/`)
- [ ] T025 [P] [US11] Docs: `docs/private-boards.md`, including what is enforced and what is instructions only (FR-079), and the instance-owner note (research R12)

**Checkpoint B**: SC-009 and SC-010 red tests pass.

---

## Phase 4: User Stories 3, 4 and 5 - placement (unit C, P1)

Independent test: quickstart §2.

- [ ] T026 [US3] Tables `calendar_day_overrides`, `calendar_busy_blocks`, `calendar_work_blocks`, `calendar_deadline_states`, `calendar_changes`; store functions in `G/calendar/store.ts`; every write records a change (FR-072)
- [ ] T027 [P] [US3] Busy, time-off, override and schedule routes per contracts/calendar-api.md in `G/calendar/routes.ts`
- [ ] T028 [P] [US4] Placer core in `G/calendar/placer/place.ts`: free-time computation from schedules, overrides, busy, external events, pins and buffers (FR-021, FR-025, FR-029, FR-029a), including repeating busy blocks; tests on fixtures
- [ ] T029 [US4] Placer ordering and chunking (FR-023, FR-024, FR-027, FR-038 daily cap, FR-015 start date) in `G/calendar/placer/order.ts`; tests: hard deadline outside hours, no-chunks, final short remainder, daily cap spreading
- [ ] T030 [US4] Repair and replan modes (plan §2), freeze window (FR-026), pins never moved (FR-022, SC-007 red test), past blocks untouched (FR-031), reasons on every block (FR-039)
- [ ] T031 [US4] Deadline states and the at-risk list (FR-030, FR-032, the why of FR-033), day load (FR-035) in `G/calendar/placer/risk.ts`; tests at each boundary of the margins
- [ ] T032 [US4] Repair service in `G/calendar/repair-service.ts`: debounced per owner on every relevant change, a 5-minute sweep for time-based states; applies repair as a change set; time off clears a day within 1 minute (SC-002)
- [ ] T033 [US4] Warnings (FR-033): attention items of kind `deadline`, operator connector delivery through `notifyOperatorChannel` with the told-once marker released on failure; quick fixes as routes that apply and repair
- [ ] T034 [P] [US4] Re-plan from now (FR-036) and day-load defer (FR-035) routes
- [ ] T035 [P] [US5] Progress: `doneMin` on blocks and `progressMin` on the Todo, remaining recomputed, done or closed Todos lose future blocks (FR-014, FR-028)
- [ ] T036 [P] [US4] Block routes (person-placed, move pins, delete) and "what moved since seen" (FR-034)

**Checkpoint C**: the placer keeps a calendar valid with no session; SC-002 and SC-007 pass.

---

## Phase 5: User Stories 1 and 2 - the calendar on screen (unit D, P1)

Independent test: spec stories 1 and 2; quickstart §6.

- [ ] T037 [US1] Route and nav: `APP_ROUTES` (`W/lib/app-routes.ts`), `routeElements` (`W/main.tsx`), `BASE_NAV_ITEMS` (`W/lib/nav.ts`), `PaneTabKind` (`W/routes/chat/layout/tab-kind.ts`), member routes (`W/routes/member/member-routes.tsx`), and Calendar in the phone board view switch (`W/routes/todos/board/board-view-switch.tsx`)
- [ ] T038 [US1] Calendar data hook under `['work-items', 'calendar', owner]` in `W/routes/calendar/use-calendar.ts`; invalidated by `company:changed`
- [ ] T039 [US1] Day and week grid on CSS grid with tokens only in `W/routes/calendar/grid/` (FR-001 to FR-003, FR-007); zone arithmetic with `@internationalized/date`
- [ ] T040 [P] [US1] Deadline strip at the top of each day, "Deadline: X" with the time when set (FR-004)
- [ ] T041 [P] [US1] Phone day view at 700 px and below, no horizontal scroll (FR-002, SC-006); actions sheet to mark done, move, re-plan (FR-008)
- [ ] T042 [US1] Desktop drag of blocks and of unscheduled Todos from the side list, using the `useBoardDrag` pattern (FR-006)
- [ ] T043 [P] [US1] At-risk drawer, day load markers, "what moved" panel, why-here popover, sync status line (FR-030, FR-034, FR-035, FR-039, FR-009)
- [ ] T044 [US2] Date-or-time picker replacing the 12:00/00:00 UTC writes (`W/routes/todos/pickers/picker-contents.tsx`); `formatDue`, `formatDueLong`, `matchesDueFilter` in the user's zone (`W/routes/todos/board/card.tsx`, `W/routes/todos/task-page/rail-rows.tsx`, `W/lib/todos.ts`)
- [ ] T045 [US2] Scheduling fields on the Todo page: estimate (with suggested and default marks), progress, chunking, daily cap, schedule, deadline kind, fixed time, auto-schedule (`W/routes/todos/task-page/`)
- [ ] T046 [P] [US3] Busy blocks, time off and day override editors on the calendar
- [ ] T047 [P] [US1] Calendar settings section: time zone, schedules, buffers, config file editor with problems (`W/routes/settings/page.tsx`), member time zone in `W/components/member/account-menu.tsx`
- [ ] T048 [P] [US4] `deadline` attention kind in `W/routes/todos/needs-you-support.ts` and the Needs-you view

**Checkpoint D**: a user can plan a week by hand and see the placer's plan on phone and desktop.

---

## Phase 6: User Stories 4 and 9 - scheduler runs and the config file (unit E, P1/P2)

Independent test: quickstart §3; spec story 9.

- [ ] T049 [US9] Template `T/calendar.md` and per-user seeding with `wx` on enable; parser with problems in `G/calendar/runs/config.ts` (contracts/config-file.md); problems hold runs, not the placer
- [ ] T050 [US4] `calendar_runs` table; durable single flight; boot closes `running` rows as interrupted (FR-055)
- [ ] T051 [US4] Fingerprint of FR-053's inputs and the skip; daily cap and `runnerRefusal` checks; skip and refusal recorded (FR-053, FR-058)
- [ ] T052 [US4] `calendar-run` toolset: `HundredfoldToolset` (`G/shared/types.ts`), `toolsFor` (`G/mcp/toolsets.ts`), tools in `G/mcp/calendar-run-tools.ts` per contracts/mcp-calendar.md
- [ ] T053 [US4] Session start through `spawnSession` with the config's employee (none by default), engine, model and effort; prompt from the skill body, config and run id (research R5)
- [ ] T054 [US4] Change-set validation against FR-021 to FR-026 and newer manual edits; partial apply in one transaction; rejected changes recorded (FR-056)
- [ ] T055 [US4] Run record and undo (FR-057); runs list and undo routes
- [ ] T056 [US4] Cron action `calendar`: `CronAction` and `CRON_ACTIONS` (`G/shared/types.ts`, `G/cron/actions.ts`), job seeded disabled with its own marker and enabled on the first calendar enable (FR-052); fix the stale comment at `G/shared/types.ts:680`
- [ ] T057 [US4] Built-in triggers: time off, busy blocks, overrides, sync changes and scheduling edits request a run after a 2-minute quiet period, folded (FR-054, FR-055)
- [ ] T058 [P] [US9] Skill `T/skills/calendar-scheduler/SKILL.md`: what to adjust, estimates as suggested (Q3), ordering, rules from the config, explaining decisions and what it decided against
- [ ] T059 [P] [US4] Web: runs history, a run's detail and undo, "Run now"

**Checkpoint E**: hourly runs adjust and explain the plan; a quiet hour costs nothing (SC-004).

---

## Phase 7: User Story 8 - employees change the calendar (unit F, P2)

Independent test: spec story 8.

- [ ] T060 [US8] Gated `calendar` tool in `G/mcp/calendar-tools.ts`, built only when `calendar.enabled` (`G/mcp/server.ts`), per contracts/mcp-calendar.md; results carry the private notice when they hold private content
- [ ] T061 [US8] Budget: a second case in `G/mcp/__tests__/tool-manifest-budget.test.ts` with the calendar on, ceiling `4760 + 300` on pi, rpc and openai each within their own; the default case unchanged at 53 tools
- [ ] T062 [US8] Owner rules for employees (spec A4): the operator's calendar open to any employee; another user's only on that user's request or grant; recent changes list with undo for non-owner changes (FR-072)

---

## Phase 8: User Story 6 - Google (unit G, P1)

Independent test: quickstart §5. Security sign-off by the operator before this unit merges
(plan R-e).

- [ ] T063 [US6] Tables `calendar_connections`, `calendar_external_events`; token files under `secrets/calendar/` with mode 0600, never read by sessions (`G/shared/protected-home-entries.ts`)
- [ ] T064 [US6] OAuth with PKCE and paste-back in `G/calendar/google/oauth.ts`: start, finish, state and verifier kept 10 minutes; refresh with backoff; status `auth_expired` told once
- [ ] T065 [US6] Scope check on a test account (research R7); record the final set in `docs/calendar.md`
- [ ] T066 [US6] REST client over `fetch` with fakeable transport in `G/calendar/google/client.ts`; dedicated calendar create, list calendars, incremental event reads with `syncToken` and full-resync on 410
- [ ] T067 [US6] Writes of blocks, fixed times and deadlines with the private marker and version (FR-061, FR-062, FR-065 no stray events)
- [ ] T068 [US6] Two-way rules of FR-064 in `G/calendar/google/reconcile.ts`: own events moved, renamed, deleted; linked events; later wins; never touching what FR-064 forbids; tests per rule with a fake Google
- [ ] T069 [US6] Sync loop per owner every 15 minutes and before runs; triggers repair and a run when external changes arrive
- [ ] T070 [P] [US6] Event to Todo, unlink, ignore (FR-064, FR-069) routes
- [ ] T071 [P] [US6] Disconnect with optional calendar deletion (FR-065)
- [ ] T072 [P] [US6] Web: connect flow with the paste-back step, calendar choice, hide titles, Todo rules, status (FR-009); operator client settings
- [ ] T073 [P] [US6] Docs: Google setup in about 15 minutes (SC-008), the unverified screen, the 100-user cap, backups include tokens (plan R-e)

---

## Phase 9: User Story 7 - repeating Todos (unit H, P1)

Independent test: spec story 7.

- [ ] T074 [US7] Tables `calendar_series`, `calendar_occurrences`; series routes including pause and end date (FR-040, FR-048)
- [ ] T075 [US7] Materialiser in `G/calendar/series.ts`: occurrences created lead time ahead, linked, fixed time or auto-scheduled within the period (FR-041, FR-042)
- [ ] T076 [US7] Must-do stacking, oldest first, stack limit to at-risk (FR-043, FR-044); skippable auto-close as `cancelled` with outcome `skipped` (FR-045, research R10); skip by hand (FR-046); edits affect future occurrences only (FR-047); tests with an injected clock across missed periods
- [ ] T077 [P] [US7] Web: series editor, stacked count, faded skipped occurrences

---

## Phase 10: Hooks and notifications (unit I)

- [ ] T078 Board hook events `todo.scheduling_changed` (`G/shared/board-hooks-config.ts`, `G/board-hooks/events.ts`) and calendar events with a calendar payload and the `calendar_hook_runs` table (research R8); `docs/board-hooks.md` updated, its "time-based events out of scope" line corrected
- [ ] T079 Block-start notifications and the daily plan (FR-037), off by default, from the repair service's timer; operator connector, in-app, and phone notifications through the shell's `notifications.present` (`W/platform/contracts.ts`)

---

## Phase 11: Polish

- [ ] T080 [P] `docs/calendar.md`: using the calendar, the config file, runs and costs, privacy
- [ ] T081 Performance check: placer repair under 50 ms for 200 Todos over 14 days; calendar read under 150 ms for a week
- [ ] T082 End-to-end run of quickstart.md on a sandbox; evidence on the last PR

## Dependencies

```text
A ──► B
A ──► C ──► D
        ├──► E ──► I
        ├──► F (also needs B)
        ├──► G
        └──► H
```

B, C and G can be built in parallel after A. D, E, F and H follow C. I follows E. Story 10
has no tasks in this release.

## Parallel examples

- After A: one developer on B (privacy), one on C (placer), one on G's OAuth and client
  (T063 to T066), which needs no placer.
- Inside C: T027, T028 and T035 touch different files.
- Inside D: T040, T041, T043, T046, T047 and T048 are separate components.

## Implementation strategy

MVP for the operator: A, C, D and E give a working personal calendar with auto-scheduling
and no external sync. B ships before any user other than the operator turns a calendar on.
G is the next most valuable unit. H, F and I complete release 1.
