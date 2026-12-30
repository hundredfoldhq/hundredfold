# Tasks: Order Between Todos on the Calendar

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md),
[contracts/http.md](contracts/http.md), [quickstart.md](quickstart.md)

Units are pull requests into `feat/calendar-order`, which has one pull request to `main`. `[P]` marks a task that can run beside the
others of its unit. `[US1]` to `[US4]` are the spec's stories; a task without one serves them all.

| Unit | What | Needs | Wave | Review |
| --- | --- | --- | --- | --- |
| A | Tables, rows, loops, matching days, the facts for the placer, reading and writing | — | 1 | principal |
| B | The placer keeps an order | T001's types | 1 | principal |
| C | The calendar uses both: snapshots, repairs, runs, reasons, held Todos, fixes | A, B | 2 | principal |
| D | A pair's later one is skipped and brought back | A | 2 | senior |
| E | Web: setting an order, on a Todo and on a repeat | contracts/http.md | 2 | senior |
| F | Web: the calendar says why, and what to do | C's shapes from contracts/http.md | 3 | senior |
| G | Agents, docs, the whole: journeys, privacy, speed | all | 4 | principal |

At most three units run at once. Every unit: a red test first where behaviour changes; only the touched tests while working, with
`--maxWorkers=4` and `nice -n 10`; the full suite once, by unit G; screenshots of each changed screen at 1440×900 and 390×844, light and
dark, on the pull request; no internal ids, names or hosts in code, text or images. Paths are under `packages/hundredfold/src/calendar/`
unless they say otherwise.

## Phase 1: Foundation (units A and B)

### Unit A: what the orders are

- [ ] T001 Add `PlacerOrder` and `PlacerSnapshot.orders` to `placer/types.ts`, exactly as data-model.md has them, with the new `UnplacedWhy`, `AtRiskItem` and `RiskReason` values. Merged into `feat/calendar-order` first, by itself, so that unit B can start.
- [ ] T002 `orders/schema.ts`: the three tables and `meta.calendar_orders_since`, registered at the end of both lists in `../work-items/migrate.ts`. Tests: a database an older build has used boots and gets them; the marker is written once; an older build boots on the new database.
- [ ] T003 `orders/graph.ts`: who has to wait for whom, and loops (data-model.md, FR-004). Tests: a loop through each mix of the two settings and a link; X after P with P's sub-Todo after X is refused; two sub-Todos of one parent, two repeats under one parent, and links that cross between two parents are not loops; of existing links that make a loop the newest is set aside, and counts again when another goes; a link between two days of one repeat is set aside.
- [ ] T004 [US1] `orders/pairs.ts`: match the days of two repeats (FR-020, research R4). Tests: daily with daily; weekdays with daily; Monday with Wednesday; daily with Thursdays; fortnightly with weekly; monthly with weekly; the later repeat's first day; a paused, ended or changed earlier repeat, whose existing Todos still match; days across a clock change.
- [ ] T005 `orders/store.ts`: rows, links and set-aside, and the operations of contracts/http.md in one transaction, each recorded in the change log on the later one (`todo_schedule` or `series`). Tests: each operation twice; one failing leaves none done; `replace` for a link adds a link; a link removed and added again is not set aside; one pair never has both settings.
- [ ] T006 `orders/resolve.ts`: each order's `state` in the sequence of data-model.md, and the `PlacerOrder` list for a calendar. Tests: a row for each `state`; FR-019 with sub-Todos on this calendar, on another and with no plan; the earlier one on another person's calendar; one the calendar's owner may not read, which gives `hold` or nothing and no date; `@operator` with the operator's own account; a pair that had its turn; a link whose later Todo is not scheduled automatically; an earlier repeat that is full (research R4).
- [ ] T007 `orders` on `PATCH /api/work-items/:id/schedule` (`schedule-patch.ts:47`) and on `POST` and `PATCH /api/calendar/series` (`series-routes.ts:277`). Tests: each refusal in contracts/http.md; a stale `expectedVersion` changes nothing; a new repeat with a refused order is not made; who may write, for a person, a member, a member's agent, a session with and without that calendar, and the remote connector.
- [ ] T008 `orders/view.ts`, and `orders` on `todo-schedule.ts:131` and `series.ts:608`. Both ends are announced when an order changes. Tests: `earlier: null` for a hidden one, which can still be removed by its id; a hidden later one is left out of `before`; a loop's refusal names only what the caller may read; a day's Todo shows its repeat's orders and the matched day; `withheldSeries` says nothing of orders; a session that reads a private title takes its board's mark.

### Unit B: the placer keeps them

All of it is pure: fixtures in `placer/__tests__/`, no tables.

- [ ] T010 `placer/after.ts`: the floor of a later one, by data-model.md's table. A test for each cell, for several orders at once, and for a due date that passes while the earlier one is open.
- [ ] T011 Turns (research R2): `placer/order.ts:85` and `runPass`. Tests: an earlier one with no deadline goes before the work its later one's deadline beats; it does not gain a hard deadline's buffers or hours; a chain; a parent's sub-Todos; the walk puts every earlier one first when all else is equal.
- [ ] T012 [US1] [US2] The floor at every step that finds time in `placer/pass.ts` (research R3): a preview's kept time, a preferred time, filling, `releaseLate`, sliding into freed time, a hard deadline's wider hours, minimum chunks and "no chunks". A test for each.
- [ ] T013 Letting go only what is broken, and running again (research R3, P4). Tests: a new earlier one takes the time its later one held; a calendar in order is placed in one pass, counted; a block inside the freeze window that breaks an order moves; one that has started, is pinned, fixed, from the external calendar or partly done does not.
- [ ] T014 [US4] An earlier one goes in front of a later one that stays put, only when all its work fits (FR-012), up a chain too. Test: with no room, neither moves, on the first repair and on the second.
- [ ] T015 A later one from a repeat is placed no later than its period's end while the period is running (spec, edge cases). Tests: no time left today; an overdue must-do.
- [ ] T016 Results in `placer/risk.ts`: `waiting_for_order` with `waitsFor`, `out_of_order` once for each order, `order` on `RiskReason` with its words. `waiting_for_order` is not a fault in the at-risk list.
- [ ] T017 `blockRefusal`'s companion for a whole set of changes: which orders a calendar breaks (FR-014), used by unit C.
- [ ] T018 Invariants beside `placer/__tests__/invariants.test.ts`, over random calendars with orders: SC-001; a second repair changes nothing; pinned, fixed and started blocks never move; it ends. And SC-004: every existing placer fixture gives the same result with `orders: []` and with none, and the first is the second in one pass.

**Checkpoint**: given orders as facts, the plan keeps them; given rows and links, the facts are right. Nothing calls either yet.

## Phase 2: User Story 1 (P1) and User Story 2 (P1), the calendar uses them (unit C)

**Goal**: orders set through the API and existing "Blocked by" links decide where work goes.

**Independent test**: quickstart.md steps 1 to 8, with curl.

- [ ] T020 [US1] [US2] `orders` in `buildSnapshot` and `buildPlanningSnapshot` (`snapshot.ts:198`), left out when there are none. A run's fingerprint is unchanged without orders, and changes when one does.
- [ ] T021 [US1] Previews (`preview-plan.ts:111`): orders between previews, made Todos and fixed-time days (`plannedUntil`); a preview whose earlier Todo was skipped under "Must come after" is not shown. Test: quickstart.md steps 1 to 3 and 5 across the whole horizon, before and after each day's Todos are made.
- [ ] T022 [US1] An earlier repeat's Todo is made no later than the one that waits for it (`series.ts:356`, research R4). Tests: two lead times; a chain; its own `leadMin` in replies is unchanged.
- [ ] T023 [US1] Turns that have passed (`calendar_turns`, research R5), written in `apply.ts:83`. Tests: step 4, with a sweep long after the block ended; a read between the end and the sweep; a block in two parts has its turn after the second; a gateway that was down.
- [ ] T024 [US2] Repairs reach the calendars of whatever waits (`repair-service.ts:48`, `:119`): the earlier one's status, dates, sub-Todos, calendar and board, an order added, removed or set aside, and a link added or removed. A test for each, on two calendars.
- [ ] T025 [US2] FR-037 and FR-038 end to end: a database with old links boots; Todos blocked by one cancelled before it do not move.
- [ ] T026 [US4] A run's changes (`runs/validate.ts:233`): a set that breaks an order loses the change that breaks it, and moving both ends in one run is accepted. The scheduler session's proposal carries the orders, in `runs/context.ts`.
- [ ] T027 [US2] Other writers of blocks: lighten a day (`actions.ts:181`), re-plan from now, undo of a run, of a change and of a close. Test for each: the repair that follows leaves every order kept, and an undo is not undone by it unless it broke one.
- [ ] T028 [US3] Held Todos (research R8): under At risk in `read.ts`, and a clause in `attention.ts:17`. Tests: each way it starts and ends; a link between two Todos no calendar plans is in neither; a held repeat is told once.
- [ ] T029 [US4] `after`, `outOfOrder`, `waitsFor` and the two at-risk kinds in `read.ts`, narrowed in `privacy/calendar-replies.ts:195` for each reader; `planned.ts:152` and `not-scheduled.ts:18`; the stored reason names nobody (P10). Tests: contracts/http.md field by field, for the owner, a granted person, a member and a session.
- [ ] T030 [US4] The quick fix `set_aside_order` (`fixes.ts:181`, `plan-routes.ts:172`), and its words in a warning.
- [ ] T031 [US4] `changeId` on a block's move (`block-routes.ts`). Test: undoing it puts back both ends when the earlier one moved.
- [ ] T032 SC-005: a timed test, 200 open Todos, 50 orders, one of them broken, against the same calendar without them.

**Checkpoint**: quickstart.md steps 1 to 8, 11 to 13 and 16 pass with curl.

## Phase 3: User Story 3 (P2), pairs that must (unit D)

**Goal**: skipping one day's earlier Todo drops that day's later one, and nothing else.

**Independent test**: quickstart.md step 10.

- [ ] T040 [US3] `orders/skips.ts`: skip a pair's later one, at the end of `sweepSeries` and in `occurrenceChanged` (`repair-service.ts:135`), with `skippedFor` (research R6). Tests: skipped by hand, by the calendar, by a member and by an agent; a chain in one sweep; one being worked on, in review or with open sub-Todos stays; "Comes after" drops nothing; other days are untouched (SC-006); a one-off Todo that follows that day's Todo is held, not skipped.
- [ ] T041 [US3] Bring it back (FR-032). Tests: reopened, undone, undone in a cascade; `reopened_at` stays empty and it is skipped as usual the next day; its dispatch, sprint and blocks are as an undo of a close leaves them; one a person cancelled themselves stays cancelled; one a person reopened alone is not skipped again.
- [ ] T042 [US3] A deleted earlier repeat, one that starts an agent, and one paused: its orders' `state`, and the later repeat goes ahead.

## Phase 4: Setting an order (unit E, US1 and US3)

**Independent test**: SC-002, timed, on a desktop and a phone.

- [ ] T050 `web/src/lib/orders.ts`: the types and calls of contracts/http.md, and the words for each `state`. Used by units E and F.
- [ ] T051 [US1] An **Order** group in a repeat's settings (`web/src/routes/calendar/series/series-rail.tsx:341`): the orders it has, adding one by choosing the setting and then a repeat or a Todo, removing, setting aside and counting again. Saved with the rest of the editor, for a new repeat too. A refusal keeps what was typed and names the loop.
- [ ] T052 [US2] [US3] On a Todo's page, **Comes after** and **Must come after** beside the links (`web/src/routes/todos/task-page/relations.tsx:22`), and **Comes before** to read; a day's Todo shows its repeat's orders and opens the repeat to change them. Shown only while the calendar is on and to who may edit its schedule.
- [ ] T053 [US3] The three choices for a held Todo or repeat, in one component, on the Todo's page and in the repeat's editor. "End the repeat" is the delete there is today, with its question.
- [ ] T054 [US2] A "Blocked by" row says when the calendar has set it aside, and can make it count again.

## Phase 5: User Story 4 (P2), the calendar says so (unit F)

**Independent test**: quickstart.md steps 9 and 12 to 14 in a browser.

- [ ] T060 [US4] A block's facts name what it comes after (`web/src/routes/calendar/detail/block-facts.tsx:46`), and a block out of order says so in words on its card and in its detail, in the day, week, month and agenda.
- [ ] T061 [US4] At risk: `out_of_order` and `held` rows and their detail, with T053's choices (`web/src/routes/calendar/lists/at-risk-list.tsx:17`).
- [ ] T062 [US4] Unscheduled and the Planned line: "waiting for …", with the Todo to open.
- [ ] T063 [US4] A notice after a block is moved, by dragging, by the keyboard and by the phone's sheet, that says when it is out of order and offers **Undo** (`web/src/routes/calendar/grid/use-drop.ts`).
- [ ] T064 [US4] The quick fix (`web/src/routes/calendar/detail/quick-fixes.tsx:13`).
- [ ] T065 [US3] A dropped Todo is shown faded on its day as a skipped one is, and says what it was skipped for.

## Phase 6: The whole (unit G)

- [ ] T070 [P] Agents: `orders` through `set_todo` and `repeat` (`../mcp/calendar-tools.ts:73`, `../mcp/calendar-repeat.ts:132`), with each order in words in the replies, and `template/skills/calendar/SKILL.md` and `calendar-scheduler/SKILL.md`. The manifest test passes with `WITH_CALENDAR` and the attested hashes unchanged. Tests over the real routes.
- [ ] T071 [P] Docs: `docs/calendar-repeating.md`, `calendar-planning.md` ("Which work goes first"), `calendar-deadlines.md`, `todos.md` and `calendar-agents.md`; the header of `../work-items/relations.ts`; `specs/013-todo-calendar/spec.md` A11 and its FR-027 point here. The root pull request says for the release notes that "Blocked by" links now count.
- [ ] T072 The privacy sweep over every reply that carries an order, and FR-045 by its effect: quickstart.md step 16, comparing the owner's calendar before and after.
- [ ] T073 The whole of quickstart.md in a sandbox, in a browser, on a phone's size and with the keyboard, with screenshots on the root pull request.
- [ ] T074 Re-check plan.md's references, tick these tasks, then the full suite, typecheck, lint, footguns and build, once.

## Requirements and where they are met

| Requirement | Tasks |
| --- | --- |
| FR-001, FR-002, FR-005, FR-006 | T005, T007, T051, T052 |
| FR-003 | T008, T052 |
| FR-004 | T003, T007 |
| FR-007 | T007, T070 |
| FR-008 | T021, T024 |
| FR-010, FR-011 | T012, T013, T018 |
| FR-012 | T013, T014 |
| FR-013 | T011 |
| FR-014 | T017, T026 |
| FR-015, FR-016 | T006, T010 |
| FR-017 | T018, T020 |
| FR-018, FR-019 | T006 |
| FR-020 | T004, T021 |
| FR-021 | T006, T023 |
| FR-030 | T006, T021 |
| FR-031 | T040 |
| FR-032 | T041 |
| FR-033, FR-035, FR-036 | T005, T028, T053, T061 |
| FR-034 | T029 (no close is refused for an order) |
| FR-037, FR-038 | T002, T006, T025 |
| FR-040, FR-041 | T029, T060, T062 |
| FR-042 | T016, T060, T061 |
| FR-043 | T031, T063 |
| FR-044 | T016, T030, T064 |
| FR-045 | T006, T008, T029, T072 |
| SC-001, SC-004 | T018 |
| SC-002 | T051, T073 |
| SC-003 | T016, T028, T029 |
| SC-005 | T032 |
| SC-006 | T040 |

## Dependencies

- T001 alone first. Then A and B side by side.
- C needs A and B. D needs A. E needs only the contract, and is checked against A. So wave 2 is C, D and E.
- F needs C, and E's T050 and T053. G is last.
- In a unit, tasks run in order unless marked `[P]`.

## Strategy

The first usable version is units A to D, with orders set through the API or by an agent. E makes it usable by a person; F explains it.
Nothing reaches `main` until G has passed.
