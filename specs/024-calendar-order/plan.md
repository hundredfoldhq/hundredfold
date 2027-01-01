# Implementation Plan: Order Between Todos on the Calendar

**Branch**: `spec/calendar-order` | **Date**: 2026-12-30 | **Spec**: [spec.md](spec.md)

**Status**: the operator asked for the plan and tasks to be built once principal QA has passed them.

## Summary

An order is a row that names an earlier one and a later one, each a Todo or a repeat. Existing "Blocked by" links are read beside
those rows. Before the placer runs, one module turns all of them into plain facts about the Todos on that calendar: which ones
wait for which, and how. The placer stays pure. It takes Todos earlier-first, starts each one after what it waits for, and lets go
of what breaks an order. Skipping a pair's later one, and bringing it back, happen in the sweep that already skips repeats.

Four additive tables, one `meta` row, two internal options on `transition()`, no new route, no agent tool and no config key.

## What exists today

Written with `main` at `32f981521` merged in; the line numbers were checked again on the finished branch. Paths are under `packages/`; `C/` is `hundredfold/src/calendar/`.

| `path:line` | What it is | Used how |
| --- | --- | --- |
| `C/snapshot.ts:72`, `:233`, `:288`, `:298` | The query for the placer's Todos, and the snapshots a read and a placement use | Both gain `orders`, left out when there are none (FR-017) |
| `C/preview-plan.ts:123`, `C/placer/place.ts:137` | Plans the coming days of repeats as if they were Todos, before the calendar itself | Given the orders between previews and Todos, and where a real earlier Todo goes (R3) |
| `C/placer/types.ts:200`, `:286`, `:314` | The placer's snapshot, why work has no time, and the at-risk items | One field, one reason, two item kinds |
| `C/placer/freed.ts:14`, `:35` | What was open at the last placement, and what has opened since | Also each later one's floor, so that time an order kept empty is filled when the order lets go (R3) |
| `C/placer/order.ts:95` | Who gets time first | Its answer is re-sorted when there are orders (R2) |
| `C/placer/pass.ts:838` | One placement: keep, trim, fill, slide | Orders are asked at each step (R3) |
| `C/placer/pass.ts:463` | Lets a block go when its work now fits before the deadline | The pattern for moving an earlier one in front of a fixed later one |
| `C/placer/pass.ts:575`, `:617`, `C/placer/freed.ts:73` | Place a job, reconsider its preferred time, slide it forward | Given a job whose earliest start is its order's |
| `C/placer/place.ts:23` | The dry run that deadline states are read from | Unchanged: it is a pass |
| `C/placer/pass.ts:341`, `C/runs/validate.ts:274` | Whether a run's change may stand | One more check, on the result as a whole |
| `C/placer/risk.ts:102`, `:223` | Why a deadline is at risk; the at-risk list | Say so when an order is why |
| `C/apply.ts:84` | Runs the placer and writes its result in one change set | Records whose turn has passed, first (R5) |
| `C/repair-service.ts:52`, `:137`, `:154` | Which calendars a Todo's change reaches | Also those of the Todos and repeats that wait for it |
| `C/series.ts:356`, `:474`, `:507`, `:598` | Make, skip and end a repeat's Todos; one repeat's sweep | Pairs are skipped after both repeats are made (R6) |
| `C/occurrence-dispatch.ts:40` | Opens an occurrence whose close was undone, and leaves `reopened_at` alone | Reused to bring a skipped later one back (R6) |
| `hundredfold/src/work-items/transitions.ts:170`, `hundredfold/src/work-items/undo-close.ts:82`, `:115` | The one way a status changes, and how a move into `done` is taken back; a move into `cancelled` is not | Two options for the calendar alone: a skip that keeps what it cleared, and taking that skip back (R6) |
| `C/undo-change.ts:441`, `C/routes.ts:306`, `C/plan-routes.ts:131`, `C/google/context.ts:63`, `hundredfold/src/accounts/member-calendar.ts:87` | The five callers of `writeSchedule` | Each says which earlier ends its caller may read (R7) |
| `hundredfold/src/gateway/department-scope/gate.ts:157`, `hundredfold/src/gateway/department-scope/rules.ts:67` | Holds a link's other end to the session's department; `/schedule` checks the Todo in its path only | Not changed: the earlier end is checked where it is read (R7) |
| `C/series-preview.ts:108`, `:202` | Which days of a repeat are still to come | The other half of matching days (R4) |
| `C/schedule-patch.ts:52`, `C/series-routes.ts:326` | The fields a Todo's schedule and a repeat accept | One more field on each: `orders` (R7) |
| `C/todo-schedule.ts:131`, `C/series.ts:670` | What a Todo's schedule and a repeat answer | One more field on each |
| `C/privacy/calendar-replies.ts:235` | What each reader may have of a calendar | Every new field is narrowed here |
| `C/planned.ts:160`, `C/not-scheduled.ts:19` | The Todo's Planned line, and why it has no time | "waiting for …" |
| `C/fixes.ts:217` | Quick fixes, each checked by placing a copy | One more kind |
| `C/attention.ts:28` | A clause of the operator's attention queue | One more clause, for a held Todo |
| `C/backfill.ts:10` | A one-time marker in `meta` | The same way, for the moment orders began (FR-037) |
| `C/placement-schema.ts:79` | The change log's kinds of entity, held by a CHECK | Not touched: an order is recorded on its later one, as `todo_schedule` or `series` |
| `hundredfold/src/work-items/migrate.ts:568` | How an additive table is registered | The four tables join at the end |
| `hundredfold/src/work-items/relations.ts:26`, `:122` | Kinds of link, held by a CHECK, and how one is added | Read only, but for "Wait for another Todo" (R1) |
| `hundredfold/src/work-items/relations.ts:169` | Who may remove a link | Why a set-aside link stays (FR-035) |
| `hundredfold/src/work-items/dependency-release.ts:65` | Releases Todos from the `Blocked` column | Not touched |
| `hundredfold/src/mcp/calendar-tools.ts:73`, `hundredfold/src/mcp/calendar-repeat.ts:145` | The agent tool's `set_todo` and `repeat`, whose `args` are open | Take `orders` with no change to the schema (R7) |
| `hundredfold/src/mcp/__tests__/tool-manifest-budget.test.ts:406` | The pinned size of the manifest | Must not change |
| `web/src/routes/todos/task-page/relation-add.tsx:22` | The Todo page's links and how one is added | Two more kinds to add, and three to show |
| `web/src/routes/calendar/series/series-rail.tsx:347` | A repeat's settings | A group for orders |
| `web/src/routes/calendar/lists/risk-rows.ts:6`, `web/src/routes/calendar/lists/at-risk-list.tsx:82` | At risk rows and their detail | Two more kinds |
| `web/src/routes/calendar/detail/block-facts.tsx:48`, `quick-fixes.tsx:15` | A block's facts; quick fixes | One row; one kind |
| `web/src/routes/calendar/mark-done.ts:38` | A notice with **Undo** after marking done | The same for a drag, which has none today (FR-043) |

## Technical Context

**Language**: TypeScript; Node gateway, React web app. **Storage**: SQLite through better-sqlite3. **Testing**: vitest; Playwright
journeys in a sandbox instance. **Performance**: SC-005. **Scale**: 200 open Todos and 50 orders on a calendar.
**Constraints**: additive schema, no manifest tokens, a pure placer, per-file size and lint floors (`pass.ts`, `series.ts` and
`series-routes.ts` gain calls only; the rules are in modules of their own).

## Constitution Check

- **II, direction**: rung 2. The system decides when work happens, and now in what order, without the operator dragging it. It
  starts nothing and spends nothing (A1).
- **III**: no bug is claimed. The premise was run, not read (spec, "What exists today").
- **IV**: rung 1 of the ladder. No tool, and no change to a tool's schema.
- **V**: no extension point and no config key. Two of the tables exist because the rows of links and of occurrences cannot take a column (R1, R4).
- **VI**: the rules are branching logic, so each row of the spec's FR-016 table and each arrow of data-model.md has a test, the
  clock is injected, and SC-001 is a randomised invariant beside the placer's others.
- **VII**: the table above.
- **VIII**: `placer/order.ts:95`, `placer/types.ts`, `relations.ts` ("no lifecycle coupling") and `docs/calendar-planning.md`
  ("Which work goes first") say what is no longer the whole truth, and are corrected with the change.

**Post-design check**: passes. Nothing for Complexity Tracking.

## Decisions

| # | Decision | Why |
| --- | --- | --- |
| P1 | Orders live in a table of their own, not as kinds of link | R1: a link joins Todos only, and its kinds are held by a CHECK that would need the table rebuilt |
| P2 | One module (`orders/resolve.ts`) turns rows, links, sub-Todos and matched days into facts; the placer gets only orders that count | The privacy and calendar rules stay out of the placer |
| P3 | The placer takes Todos earlier-first, and an earlier one borrows the whole turn of the most urgent one that waits for it | R2, FR-013 |
| P4 | What is broken as it stands is let go first, and a pass that still finds an order broken runs again with only those blocks let go | R3: a calendar in order is never touched, no order is broken after one repair, and repeated repairs settle |
| P5 | "Had its turn" is written down when the time has passed | R5: a block that ended unworked is let go once its work is placed again |
| P6 | Whether an order counts is worked out, never stored, except what a person set aside | A loop that goes, a reopened Todo and a repeat that takes time again count again by themselves |
| P7 | A later repeat's Todo has its matched earlier day made first, and no other day; it does not count towards a must-do's stack before its time | R4: otherwise a real Todo would wait for a day that is only a preview, which a read of the calendar does not plan |
| P8 | A pair's skip keeps what it took from the Todo, and only the calendar can take it back, without `reopened_at` | R6: nothing takes back a move into `cancelled` today, and that mark would stop the calendar ever skipping it again |
| P9 | Orders are read and changed through the two routes that change a Todo's schedule and a repeat, as operations | R7: their access rules cover the later one, and a list sent whole would drop an order its sender cannot see |
| P10 | Nothing stored names the earlier one in words | FR-045: a block's stored reason says "after what it comes after", and the name is added for each reader |
| P11 | One function, required by every writer, says whether a caller may read an earlier end | R7: those routes check only the Todo in the path, and nothing there knows of departments |
| P12 | The calendar never adds a "Blocked by" link | R7: it would give members a power they do not have |
| P13 | An order's change is a row of its own in the change log, and is not undone from there | R10: in the same image, it would break Undo for the fields saved with it |
| P14 | A pair's later one is moved in the name of whoever moved the earlier one | R6: moved as the calendar, on the Todo or in the change log, a member's skip would start agents a member may not start |

## Order of work

Units are in [tasks.md](tasks.md). Each is a pull request into `feat/calendar-order`, which has one pull request to `main`.

A usable first version is units A to D with orders set through the API. The screens follow.

## Risks

| Risk | Answer |
| --- | --- |
| Existing "Blocked by" links change plans on the day it ships | FR-037 and A2; the pull request says so for the release notes; SC-004's test runs the placer's whole fixture set with and without the feature |
| A repair that never settles | P4 only ever adds to what it lets go, so it ends. A test over random calendars repairs until nothing changes and fails past a small number of repairs |
| Planning takes too long with orders | SC-005 is timed in unit B, before anything is built on it (R9) |
| Opening Todos by itself reaches further than meant | R6: legal only from a skip the calendar made, for the same earlier Todo. Prototyped, and reviewed by the principal reviewer |
| An agent reads another department's Todo through an order | R7, P11; tested on read, on write and in a loop's words |
| Moving an earlier one in front of a fixed later one, back and forth | It is let go only when all of its work fits in front, as `releaseLate` does |
| A private Todo's times leak through where a later one is put | FR-045: an earlier one its reader cannot open gives the placer no time and no date. Tested by reading the plan before and after its times change |
| The later one is dropped for a skip somebody takes back | R6, tested from each status it can have had |
| `pass.ts` grows past its size floor | The rules are in `placer/after.ts`; `pass.ts` gains calls |

## Project Structure

```text
packages/hundredfold/src/calendar/orders/
  schema.ts      # the four tables and the marker
  store.ts       # read and write rows; the operations of contracts/http.md
  graph.ts       # who has to wait for whom, and loops
  readers.ts     # which ends a caller may read
  pairs.ts       # matching the days of two repeats
  resolve.ts     # rows, links, sub-Todos and pairs, as the placer's facts
  skips.ts       # dropping and bringing back a pair's later one
  view.ts        # what a reader is told
packages/hundredfold/src/calendar/placer/after.ts   # floors, turns, broken orders
packages/web/src/lib/orders.ts
packages/web/src/routes/calendar/orders/            # the group, the picker, the held choices
```
