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
| D | A pair's later one is skipped and brought back | C | 3 | principal |
| E | Web: setting an order, on a Todo and on a repeat | contracts/http.md | 2 | senior |
| F | Web: the calendar says why, and what to do | C's shapes from contracts/http.md | 3 | senior |
| G | Agents, docs, the whole: journeys, privacy, speed | all | 4 | principal |

At most three units run at once. Every unit: a red test first where behaviour changes; only the touched tests while working, with
`--maxWorkers=4` and `nice -n 10`; the full suite once, by unit G; screenshots of each changed screen at 1440×900 and 390×844, light and
dark, on the pull request; no internal ids, names or hosts in code, text or images. Paths are under `packages/hundredfold/src/calendar/`
unless they say otherwise.

## Phase 1: Foundation (units A and B)

### Unit A: what the orders are

- [x] T001 Add `PlacerOrder` and `PlacerSnapshot.orders` to `placer/types.ts`, exactly as data-model.md has them, with the new `UnplacedWhy`, `AtRiskItem` and `RiskReason` values and `OpenTime.floors` (`placer/freed.ts`). Merged into `feat/calendar-order` first, by itself, so that unit B can start.
- [x] T002 `orders/schema.ts`: the four tables and `meta.calendar_orders_since`, registered at the end of both lists in `../work-items/migrate.ts`. Tests: a database an older build has used boots and gets them; the marker is written once; an older build boots on the new database.
- [x] T003 `orders/graph.ts`: who has to wait for whom, and loops (data-model.md, FR-004). Tests: a loop through each mix of the two settings and a link; X after P with P's sub-Todo after X is refused; two sub-Todos of one parent, two repeats under one parent, and links that cross between two parents are not loops; of existing links that make a loop the newest is set aside, and counts again when another goes; a link between two days of one repeat is set aside.
- [x] T004 [US1] `orders/pairs.ts`: match the days of two repeats (FR-020, research R4). Tests: daily with daily; weekdays with daily; Monday with Wednesday; daily with Thursdays; fortnightly with weekly; monthly with weekly; the later repeat's first day; a paused, ended or changed earlier repeat, one with a problem and one whose calendar is off, whose existing Todos still match; a skippable day that is over and was never made; days across a clock change.
- [x] T005 `orders/store.ts`: rows, links and set-aside, and the operations of contracts/http.md in one transaction, each recorded in the change log as a row of its own on the later one (research R10). Tests: each operation twice; one failing leaves none done; `replace` for a link adds `must_after` and no link; a body that changes an order and a preferred time leaves the preferred time's Undo working, and the order's row says why it has none; a link removed and added again is not set aside; one pair never has both settings.
- [x] T006 `orders/resolve.ts`: each order's `state` in the sequence of data-model.md, and the `PlacerOrder` list for a calendar. Tests: a row for each `state`; FR-019 with sub-Todos on this calendar, on another and with no plan; the earlier one on another person's calendar; one the calendar's owner may not read, which gives `hold` or nothing and no date; `@operator` with the operator's own account; a pair that had its turn; a link whose later Todo is not scheduled automatically, with a fixed time, with a hand-placed block, with an order of its own and with none of these (FR-038); each reason a matched day has no Todo yet (research R4); a later repeat with a fixed time (`laterStart`); a link and a setting between the same two Todos, which make one entry, and still one when either is set aside.
- [x] T007 `orders/readers.ts` (`readsEnd`, research R7), as a required field of `ScheduleWriteContext` in all five of its callers, and `orders` on `PATCH /api/work-items/:id/schedule` (`schedule-patch.ts:47`) and on `POST` and `PATCH /api/calendar/series` (`series-routes.ts:277`). Tests: each refusal in contracts/http.md; a stale `expectedVersion` changes nothing; a new repeat with a refused order is not made; who may write, for a person, a member, a member's agent, a session with and without that calendar, and the remote connector. For the earlier end: a department-scoped session that names a Todo of another department, or a repeat, gets the answer an unknown id gets, and a loop through one does not name it; a member and a Todo on a board they do not hold; a repeat on a calendar the caller may not use.
- [x] T008 `orders/view.ts`, and `orders` on `todo-schedule.ts:131` and `series.ts:608`, by the same `readsEnd`. Both ends are announced when an order changes. Tests: `earlier: null` for a hidden one, which can still be removed or set aside by its id, a link's included, and that id does not give the Todo away; two hidden links of the same moment; a department-scoped session reads no title, status or id of another department's Todo; a hidden later one is left out of `before`; a loop's refusal names only what the caller may read; a day's Todo shows its repeat's orders and the matched day; `withheldSeries` says nothing of orders; a session that reads a private title takes its board's mark.

### Unit B: the placer keeps them

All of it is pure: fixtures in `placer/__tests__/`, no tables.

- [x] T010 `placer/after.ts`: the floor of a later one, by data-model.md's table. A test for each cell, for several orders at once, and for a due date that passes while the earlier one is open.
- [x] T011 Turns (research R2): `placer/order.ts:85` and `runPass`. Tests: an earlier one with no deadline goes before the work its later one's deadline beats; it does not gain a hard deadline's buffers or hours; the whole turn is borrowed, so with one waiting Todo due soon and another of high priority, it ranks no higher than the better of the two; a chain; a parent's sub-Todos; the walk puts every earlier one first when all else is equal.
- [x] T012 [US1] [US2] The floor at every step that finds time in `placer/pass.ts` (research R3): a preview's kept time, a preferred time, filling, `releaseLate`, sliding into freed time, a hard deadline's wider hours, minimum chunks and "no chunks". A test for each. `releaseLate` uses the blocks that stand when it runs. A floor that falls frees the time in front of that later one alone (`OpenTime.floors`). Tests: E at 13:00 and L at 14:00, E done at 09:10, and L moves to 09:10; no other work moves into that time first; after a restart nothing moves; a Todo that has gone from `floors`, as its order was set aside or its earlier one is done, counts as fallen, and so do all when `floors` is absent after the last order goes.
- [x] T013 Letting go only what is broken, first as it stands, judged all at once, and then after a pass (research R3, P4). Tests: a new earlier one takes the time its later one held; a calendar in order is placed in one pass, counted, and so is one with an order added to a finished plan; a chain of 10 planned back to front is let go whole before the first pass; a chain of 20 planned back to back, whose first one is moved by a meeting or grows, is placed in at most 3 passes, counted, in a calendar with room and in a full one, and so is one of "Comes after"; one in the chain with enough of a gap in front of it stays where it is; a late block of an unrelated Todo is not let go for time a chain is about to take; a block a person unpinned moves as any other; work with no time gets the time a later one leaves, in the same repair; a block inside the freeze window that breaks an order moves; one that has started, is pinned, fixed, from the external calendar or partly done does not.
- [x] T014 [US4] An earlier one goes in front of a later one that stays put, only when all its work fits (FR-012), up a chain too, and in front of `laterStart`. Tests: with no room, neither moves, on the first repair and on the second; a flexible daily repeat before one fixed at 12:00.
- [x] T015 A later one from a repeat is placed no later than its period's end while the period is running (spec, edge cases). The end is `PlacerTodo.periodEnd`, not the due date. Tests: no time left today; an overdue must-do; a due date a person moved earlier or later, or took away, changes nothing about the limit.
- [x] T016 Results in `placer/risk.ts`: `waiting_for_order` with `waitsFor`, `out_of_order` once for each order, `order` on `RiskReason` with its words. `waiting_for_order` is not a fault in the at-risk list. It is said wherever the Todo would get more time without its orders, naming those of the latest floor, and it wins over no free time, no single slot and beyond the horizon. Tests: an earlier one due beyond the horizon; a repeat with no room left in its period; a calendar full either way, which stays no free time and at risk; part of the time got, the rest there without the order; of two orders, only the later floor's earlier one named.
- [x] T017 `blockRefusal`'s companion for a whole set of changes: which orders a calendar breaks (FR-014), used by unit C.
- [x] T018 Invariants beside `placer/__tests__/invariants.test.ts`, over random calendars with orders. Its generator makes one Todo for every small seed, so spread the seeds here, and assert how many orders, chains and orders broken at the start were tried. Tests: SC-001 after one repair and after one re-plan; repeated repairs stop changing anything within 10, unless the same calendar without orders does not either, which is counted and stays rare; pinned, fixed and started blocks never move; it ends. And one worked case: a pinned 09:00 to 12:00 is removed with E at 12:00 and L, which prefers 09:00, at 13:00: E goes to 09:00, and L is behind it after each repair and at 10:00 in the end. And SC-004: every existing placer fixture gives the same result with `orders: []` and with none, and the first is the second in one pass.
- [x] T019 SC-005 for the placer alone, timed against the same calendar without orders: 200 open Todos and 50 orders with none broken, one broken at the start, one that only the placement breaks, a chain of 10 back to front, and chains of 10 and 20 planned back to back whose first one is moved by a meeting, and grows. The numbers go on the pull request. If the limit is not met, stop and report: unit C waits (research R9).

**Checkpoint**: given orders as facts, the plan keeps them; given rows and links, the facts are right. Nothing calls either yet.

## Phase 2: User Story 1 (P1) and User Story 2 (P1), the calendar uses them (unit C)

**Goal**: orders set through the API and existing "Blocked by" links decide where work goes.

**Independent test**: quickstart.md steps 1 to 8, with curl.

- [x] T020 [US1] [US2] `orders` in `buildSnapshot` and `buildPlanningSnapshot` (`snapshot.ts:198`), left out when there are none. A run's fingerprint is unchanged without orders, and changes when one does. `periodEnd` for each Todo a repeat made, and for each preview.
- [x] T021 [US1] Previews (`preview-plan.ts:111`): orders between previews, made Todos and fixed-time days (`plannedUntil`, `laterStart`), and the trial placement that says where a real earlier Todo goes, whose blocks for it then stand in the placement itself (research R3); a preview whose earlier Todo was skipped under "Must come after" is not shown. Test: quickstart.md steps 1 to 3 and 5 across the whole horizon, before and after each day's Todos are made; the same with a fixed-time later repeat; a re-plan and then a repair changes nothing in these two worked cases: an earlier Todo that has a placer block, and a new one that has none. Over random re-plans, the earlier Todo is where the trial put it, and no coming day is shown before it.
- [x] T022 [US1] A later repeat's Todo has its matched earlier day made first (`series.ts:356`, research R4), in the sweep and when an order is saved. Tests: two lead times; a chain; a weekly later one with 14 days' lead makes only the matched days of a daily earlier one; a daily must-do with a stack of 1, of 2 and of 5 and days made early still makes every nearer day, in the sweep and in the previews; the same after the order is removed, and after the later repeat is deleted, with an early day still open; its count and its "stack is full" notice are as today with no order; a must-do whose stack is full, an earlier one on another person's calendar and one in a later time zone each fall under the one rule; an earlier one with a problem is no match.
- [x] T023 [US1] Turns that have passed (`calendar_turns`, research R5), written in `apply.ts:83`. Tests: step 4, with a sweep long after the block ended; a read between the end and the sweep; a block in two parts has its turn after the second; a gateway that was down.
- [x] T024 [US2] Repairs reach the calendars of whatever waits (`repair-service.ts:48`, `:119`): the earlier one's status, dates, sub-Todos, calendar and board, an order added, removed or set aside, and a link added or removed. A test for each, on two calendars.
- [x] T025 [US2] FR-037, FR-038 and A2 end to end: a database with old links boots; Todos blocked by one cancelled before it do not move; one that loses its time and has a due date is warned of; 25 such Todos are told in two messages, each once.
- [x] T026 [US4] A run's changes (`runs/validate.ts:233`): a set that breaks an order loses the change that breaks it, and moving both ends in one run is accepted. The scheduler session's proposal carries the orders, in `runs/context.ts`. Nothing a run is given names an earlier Todo its owner may not read: `unplaced` with `waitsFor` (`runs/context.ts:80`) and the at-risk list a submitted run gets back (`runs/service.ts:695`). `main` gains `runAtRisk` in `privacy/calendar-replies.ts` for the second, which narrows `with` alone: merge it in first and extend it to `earlier`. `proposalOf` filters `unplaced` by its own Todo only. A test for each.
- [x] T027 [US2] Other writers of blocks: lighten a day (`actions.ts:181`), re-plan from now, undo of a run, of a change and of a close. Test for each: the repair that follows leaves every order kept, and an undo is not undone by it unless it broke one.
- [x] T028 [US3] Held Todos (research R8): under At risk in `read.ts`, and a clause in `attention.ts:17`. Tests: each way it starts and ends; a link between two Todos no calendar plans is in neither, and one to a Todo with a fixed time is in both; a held repeat is told once; a later one that is held or waiting can be worked on, marked done and closed (FR-034).
- [x] T029 [US4] `after`, `outOfOrder`, `waitsFor` and the two at-risk kinds in `read.ts`, narrowed for each reader in `privacy/calendar-replies.ts:195` and in a run's record (`runView`, `runs/routes.ts:234`); `planned.ts:152` and `not-scheduled.ts:18`; the stored reason names nobody (P10). Tests: contracts/http.md field by field, for the owner, a granted person, a member and a session.
- [x] T030 [US4] The quick fix `set_aside_order` (`fixes.ts:181`, `plan-routes.ts:172`), with every order between the two, and its words in a warning. Test: a link and a setting between the same two are set aside together.
- [x] T031 [US4] `changeId` on a block's move (`block-routes.ts`). Test: undoing it puts back both ends when the earlier one moved.
- [x] T032 SC-005 again for a whole repair, with the tables read and the previews planned: T019's cases, the chains of 10 and 20 included.

**Checkpoint**: quickstart.md steps 1 to 8, 11 to 13 and 16 pass with curl.

## Phase 3: User Story 3 (P2), pairs that must (unit D)

**Goal**: skipping one day's earlier Todo drops that day's later one, and nothing else.

**Independent test**: quickstart.md step 10.

- [x] T039 [US3] `skippedFor` and `undoSkip` on `transition()` (research R6), in `../work-items/transitions.ts` and `undo-close.ts`. No route's body reaches either. Tests: from `backlog` and from `blocked`, with a block record, a stop's cause, a withdrawn decision and a scheduled dispatch, each is as it was; the parent's owner is told of neither when the skip is taken back before the wake is sent; refused for another earlier Todo, after any later move, from `done`, and for a cancel by a person; `undoClose` and an agent's reopen are refused as today.
- [x] T040 [US3] `orders/skips.ts` (`settlePairs`): skip a pair's later one, at the end of `sweepSeries` and of `sweepOneSeries`, which `occurrenceChanged` (`repair-service.ts:135`) already calls. It moves the later one, and writes the change log's row, in the name of whoever moved the earlier one (research R6). A reader who may not open the earlier Todo is not given `skippedFor` in the later one's history. Tests: skipped by a sweep of one repeat as well as by the full one; when a member, or a member's employee, skips the earlier one, the later one's skip starts no automation, no board hook and no at-risk hook (`calendar.at_risk_changed`) that a member's own skip would not, and wakes no parent's owner, with the later repeat on the operator's calendar and the earlier one on a member's, along a chain too, and when the operator does, it does what the operator's own skip does; skipped by hand, by the calendar, by a member and by an agent; a chain in one sweep; one being worked on, in review or with open sub-Todos stays; "Comes after" drops nothing; other days are untouched (SC-006); a one-off Todo that follows that day's Todo is held, not skipped.
- [x] T041 [US3] Bring it back (FR-032). Tests: reopened by a member and by the operator, with the same comparison as in T040, the at-risk hook included; `reopened_at` stays empty and it is skipped as usual the next day; its blocks go back where that time is free; a chain; the order removed or set aside in between; a skippable one whose period is over stays skipped, and a must-do one comes back; one a person cancelled themselves stays cancelled; one a person reopened alone is not skipped again; a gateway that stopped between the two moves catches up on its next sweep.
- [x] T042 [US3] An earlier repeat that was deleted, that starts an agent, that is paused or that has a problem: its orders' `state`, and the later repeat goes ahead.

## Phase 4: Setting an order (unit E, US1 and US3)

**Independent test**: SC-002, timed, on a desktop and a phone.

- [x] T050 `web/src/lib/orders.ts`: the types and calls of contracts/http.md, and the words for each `state`. Used by units E and F.
- [x] T051 [US1] An **Order** group in a repeat's settings (`web/src/routes/calendar/series/series-rail.tsx:341`): the orders it has, adding one by choosing the setting and then a repeat or a Todo, removing, setting aside and counting again. Saved with the rest of the editor, for a new repeat too. A refusal keeps what was typed and names the loop.
- [x] T052 [US2] [US3] On a Todo's page, **Comes after** and **Must come after** beside the links (`web/src/routes/todos/task-page/relations.tsx:22`), and **Comes before** to read; a day's Todo shows its repeat's orders and opens the repeat to change them. Shown only while the calendar is on, to whoever may read its schedule; adding, removing, setting aside, counting again and the held choices are for who may edit it.
- [x] T053 [US3] The three choices for a held Todo or repeat, in one component, on the Todo's page and in the repeat's editor. "End the repeat" is the delete there is today, with its question.
- [x] T054 [US2] A "Blocked by" row says when the calendar has set it aside, and can make it count again.

## Phase 5: User Story 4 (P2), the calendar says so (unit F)

**Independent test**: quickstart.md steps 9 and 12 to 14 in a browser.

- [x] T060 [US4] A block's facts name what it comes after (`web/src/routes/calendar/detail/block-facts.tsx:46`), and a block out of order says so in words on its card and in its detail, in the day, week, month and agenda.
- [x] T061 [US4] At risk: `out_of_order` rows, one for each order and naming both, and `held` rows, with their detail, with T053's choices (`web/src/routes/calendar/lists/at-risk-list.tsx:17`).
- [x] T062 [US4] Unscheduled and the Planned line: "waiting for …", with the Todo to open.
- [x] T063 [US4] A notice after a block is moved, by dragging, by the keyboard and by the phone's sheet, that says when it is out of order and offers **Undo** (`web/src/routes/calendar/grid/use-drop.ts`).
- [x] T064 [US4] The quick fix (`web/src/routes/calendar/detail/quick-fixes.tsx:13`): `set_aside_order` with its `orderIds`. Its words name every earlier one it sets aside, and say so where an order is the repeat's and goes for every day.
- [x] T065 [US3] A dropped Todo is shown faded on its day as a skipped one is, and says what it was skipped for. Its page's history says so too, with the way to the earlier one (`web/src/routes/todos/task-page/whisper.tsx`).
- [x] T066 [US3] A held Todo in the operator's **Needs you**: the gateway sends it with `attentionLane: "held"`, which the web app does not know yet, so it is counted in the queue and shown nowhere (`web/src/lib/parked.ts:22`, `web/src/lib/todos.ts:162`, `web/src/routes/todos/needs-you-support.ts`, `web/src/routes/todos/needs-you-view.tsx:246`). Its own group, "Waiting for your choice", and opening it leads to T053's choices. For the day's Todo of a held repeat they are on the repeat, which its page opens with "Open the repeat", and the card says it is the repeat that waits. Tests: a held Todo is shown and counted once; a blocked one stays under Blocked; it goes when the choice is made.

## Phase 6: The whole (unit G)

- [ ] T070 [P] Agents: `orders` through `set_todo` and `repeat` (`../mcp/calendar-tools.ts:73`, `../mcp/calendar-repeat.ts:132`), with each order in words in the replies, and `template/skills/calendar/SKILL.md` and `calendar-scheduler/SKILL.md`. The manifest test passes with `WITH_CALENDAR` and the attested hashes unchanged. Tests over the real routes.
- [ ] T071 [P] Docs: `docs/calendar-repeating.md`, `calendar-planning.md` ("Which work goes first"), `calendar-deadlines.md`, `todos.md` and `calendar-agents.md`; the header of `../work-items/relations.ts`; `specs/013-todo-calendar/spec.md` A11 and its FR-027 point here. The root pull request says for the release notes that "Blocked by" links now count.
- [ ] T072 The privacy sweep over every reply that carries an order, a Todo's history and the change list included, for a member and for a department-scoped session too, and FR-045 by its effect: quickstart.md steps 16 and 17, comparing the owner's calendar before and after.
- [ ] T073 The whole of quickstart.md in a sandbox, in a browser, on a phone's size and with the keyboard, with screenshots on the root pull request.
- [ ] T074 Re-check plan.md's references, tick these tasks, then the full suite, typecheck, lint, footguns and build, once.

## Requirements and where they are met

| Requirement | Tasks |
| --- | --- |
| FR-001, FR-002, FR-005 | T005, T007, T050, T051, T052 |
| FR-003 | T008, T052 |
| FR-004 | T003, T007 |
| FR-006 | T007, T008 |
| FR-007 | T007, T070 |
| FR-008 | T021, T022, T024 |
| FR-010 | T012, T013, T018, T021, T027 |
| FR-011 | T012, T018 |
| FR-012 | T013, T014, T021 |
| FR-013 | T011 |
| FR-014 | T017, T026 |
| FR-015, FR-016 | T006, T010, T015 |
| FR-017 | T018, T020 |
| FR-018, FR-019 | T006 |
| FR-020 | T004, T021, T022 |
| FR-021 | T006, T023 |
| FR-030 | T006, T021, T042 |
| FR-031 | T040, T065 |
| FR-032 | T039, T041 |
| FR-033, FR-035, FR-036 | T005, T028, T053, T054, T061 |
| FR-034 | T028 |
| FR-037, FR-038 | T002, T006, T025 |
| FR-040, FR-041 | T029, T060, T062 |
| FR-042 | T016, T060, T061 |
| FR-043 | T031, T063 |
| FR-044 | T016, T030, T064 |
| FR-045 | T006, T007, T008, T029, T040, T072 |
| SC-001, SC-004 | T018 |
| SC-002 | T051, T073 |
| SC-003 | T016, T028, T029 |
| SC-005 | T019, T032 |
| SC-006 | T040 |

T001 is the types that units A to C share. T071 is the docs, and T074 is the last check of everything.

## Dependencies

- T001 alone first. Then A and B side by side.
- C needs A and B, and does not start until T019's numbers meet SC-005. E needs only the contract, and is checked against A. So wave 2 is
  C and E.
- D follows C, as both change `series.ts`. F needs C, and E's T050 and T053. So wave 3 is D and F. G is last.
- In a unit, tasks run in order unless marked `[P]`.

## Strategy

The first usable version is units A to D, with orders set through the API or by an agent. E makes it usable by a person; F explains it.
Nothing reaches `main` until G has passed.
