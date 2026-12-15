# Implementation Plan: Projects inside departments, and boards at any scope

**Branch**: `spec/todo-projects` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)

**Status**: waiting for the operator's approval. Nothing here is built before it.

## What exists today

Read on `main` at b5320883d. Rows marked *calendar* are on `feat/todo-calendar` at 57709c0f9, which is
not on `main` yet. Re-pin all of them when the build starts. Paths are under `packages/`.

| `path:line` | What it is | Used how |
|---|---|---|
| `hundredfold/src/work-items/migrate.ts:60` | `work_items`, whose shape is verified at boot | Not touched (R1) |
| `hundredfold/src/work-items/migrate.ts:305` | `departments(slug, prefix, created_at)` | Projects reference it |
| `hundredfold/src/work-items/migrate.ts:319` | Trigger: a Todo id never changes | Why projects get no prefix (R7) |
| `hundredfold/src/work-items/migrate.ts:507`, `:556`, `:771` | How an additive table is registered, created and checked | The two new tables join here |
| `hundredfold/src/work-items/sprints-schema.ts:32`, `:47`, `:71` | Membership held by the root, its boot check, its OR filter | The pattern followed |
| `hundredfold/src/work-items/board-of.ts:7` | `boardOfTodo`: the root's department | Unchanged: the unit of roles and privacy |
| `hundredfold/src/work-items/departments.ts:91`, `:139`, `:164` | Department rows with counts; boot repair; a sub-Todo's department | Rows gain projects; the repair is the model for ours |
| `hundredfold/src/work-items/department-archive.ts:13` | Archived: no new Todos, nothing else changes | The same meaning for a project |
| `hundredfold/src/work-items/assignment.ts:89` | `departmentAfterAssignment` | One more case: in a project, stay (R8) |
| `hundredfold/src/work-items/reparent.ts:316` | `reparentWorkItem` | Settles the project |
| `hundredfold/src/work-items/store.ts:352`, `:591`, `:641`, `:821`, `:911` | Create, the root-department condition, list, and the two edits | Extended |
| `hundredfold/src/gateway/work-item-standing.ts:20` | `mayRetagTodo`: operator, creator or assignee | Who may change a project (P8) |
| `hundredfold/src/gateway/department-scope/gate.ts:124` *calendar* | Puts a scoped session's create in its own department | Keeps the project |
| `hundredfold/src/gateway/work-item-department-move-api.ts:59`, `:184` | Who counts as the operator asking; the move route | Takes refs; a move within the department opens to whoever may change the Todo's labels |
| `hundredfold/src/gateway/work-item-query.ts:124` | Reads `department`, one value | Reads several refs |
| `hundredfold/src/gateway/work-item-payload.ts:67`, `:185` | Compact and full payloads | Gain `project` |
| `hundredfold/src/gateway/control-plane-routes.ts:51` | Routes only the operator may call | Gains the project writes |
| `hundredfold/src/gateway/department-scope/rules.ts:92`, `:133` | Route table for scoped sessions; unlisted routes are refused | Every new route is classified |
| `hundredfold/src/accounts/schema.ts:27` | `board_members`, keyed on user and department | Unchanged (FR-040) |
| `hundredfold/src/accounts/member-reads.ts:38` | A member's board list, by root department | Takes refs into that department |
| `hundredfold/src/calendar/privacy/readable.ts:128` *calendar* | `Visibility`: what a reader may see | Asked about a project's department |
| `hundredfold/src/gateway/private-mark-recorder.ts:130` *calendar* | Marks a session that received private content | Learns the project answers |
| `hundredfold/src/board-walk/board.ts:153`, `board-render.ts:72` | A Todo as the board walk reads it | Names the project |
| `hundredfold/src/board-hooks/payload.ts:53` | The hook payload's Todo | Gains `project` |
| `hundredfold/src/shared/board-hooks-config.ts:23` | Hook match fields | Not extended: nobody has asked (Principle V) |
| `hundredfold/src/mcp/work-item-tools.ts:155`, `:227`, `:267`, `:499`, `:700` | List, search, create, move, list departments | Accept refs, same schemas |
| `hundredfold/src/mcp/__tests__/tool-manifest-budget.test.ts:11`, `:367` | Ceiling 4,760; Pi at 4,760 | No headroom (R4) |
| `web/src/routes/todos/board/board-route.ts:8`, `:24`, `:34` | `BoardId`, link to board, board to key | Two new kinds |
| `web/src/routes/todos/board/board-switcher.tsx:43` | The title menu | Rebuilt as the scope picker |
| `web/src/routes/todos/board/use-board.ts:36`, `:60`, `:96` | Scope to query; one query per column; its cache key | Extended |
| `web/src/routes/chat/layout/core-tab-ids.ts:7`, `tab-kind.ts:34` | `todo-board:` tabs | The model for `board:` tabs |
| `web/src/routes/todos/new-todo-dialog.tsx:37`, `task-page/props-rail.tsx:83` | Department in the create form and on the Todo page | Gain a project beside it |

**Found and rejected**: the closed pull request 95 (`feat/projects-grouping`): its registry of YAML
files and its Projects page. What carries over is in
[changes-to-other-specs.md](changes-to-other-specs.md).

## Summary

Two additive tables hold projects and which root Todo is in which. One module owns the rule that a
Todo's project is in its root's department, and every write that could break it calls that module in
its own transaction. A `department:project` ref extends the `department` values that tools, routes
and links take already. The board's id gains two kinds, and its title menu becomes the scope picker.
Roles, privacy, confinement, memory, sprints, ids and dispatch stay where they are.

## Technical Context

**Language**: TypeScript; Node gateway, React web app. **Storage**: SQLite through better-sqlite3.
**Testing**: vitest; Playwright for journeys in a sandbox instance.
**Performance**: SC-007. **Scale**: tens of departments, hundreds of projects, 10,000 Todos.
**Constraints**: additive schema, zero manifest tokens, per-file size and lint floors (new code goes in
new modules; `api.ts` and `store.ts` gain only calls).

## Constitution Check

- **II, direction**: rung 4, a better view of a decision the operator still makes, with a little of
  rung 3: an agent files and finds work by project, and a session starts with the project's purpose in
  its brief. It stops there because grouping decides nothing by itself. The board walk is told the
  project so the operator's own rules can use it.
- **III**: no bug is claimed.
- **IV**: rung 1. No new tool or parameter; arithmetic in [contracts/mcp.md](contracts/mcp.md).
- **V**: no hook match field, no settings, no project page, no saved-board store. Each lacks a user
  today.
- **VI**: the rule in data-model.md, refs, links and every privacy answer are branching logic, so
  they get tests. Menus get journeys, not markup tests.
- **VII**: the table above.
- **VIII**: comments that say a board is one department (`board-route.ts`, `use-board.ts`,
  `board-of.ts`) are corrected with the code.

**Post-design check**: passes. Nothing for Complexity Tracking.

## Decisions

| # | Decision | Why |
|---|---|---|
| P1 | A project belongs to one department for good | The rule in data-model.md stays checkable in one query |
| P2 | The root holds the project | R2 |
| P3 | Privacy, roles, confinement and memory stay on the department | R3, FR-040 to FR-045 |
| P4 | Refs, not a `project` parameter; a colon between the parts; split in one place before every gate | R4 |
| P5 | Projects or departments in one board, not both | R5 |
| P6 | Scopes live in links and tabs | R6 |
| P7 | Assignment does not move a Todo out of its project | R8 |
| P8 | Moving a Todo between projects needs the rights to change its labels (`mayRetagTodo`). Moving it between departments is unchanged | Within a department nothing changes about who can read or run it |
| P9 | A broken or mixed link is an error page, and never Everything | Showing other Todos than asked looks like data loss |
| P10 | Members get boards inside one department in this version | The member list route is per department, and a wider one is a new surface to secure |
| P11 | Boards match through the root, sub-Todos included | R8a |
| P12 | Events hold project ids, never names | A Todo's history moves with it, off private boards too |

## Design notes

**Writes.** `project-membership.ts` has `settleProject(db, item, next)`, called by create, edit,
assign and reparent. SC-003's test drives each of those writes over random trees and checks the rule
after each one.

**Refs.** `gateway/project-ref-request.ts` runs first on the routes that take refs and leaves a plain
department and a project behind it (contracts/http.md). 013's and 005's gates stay as they are, apart
from the modules named in [changes-to-other-specs.md](changes-to-other-specs.md).

**Reads.** `project-filter.ts` turns the `board` list into one SQL condition. The web asks the list
route once per column, as now.

**Privacy.** Each place a project's name can appear is on a list the privacy test walks: the project
routes, department rows, Todo payloads, trees, search, the hook payload, the board walk's view, the
brief, live frames, `project_changed` events, and the errors that list a department's projects. A
session's broad listings leave private departments' projects out, because reading one marks the
session for life.

**Picker.** One menu with two ways to act on a row: press it to open that scope, or tick its box to
build a selection. While anything is ticked a footer shows "Show 2 projects" and "Clear". Ticking the
other kind clears the first and says so in the footer. Departments fold, and the current one is open.
Typing filters by name. Arrow keys move, Right and Left unfold and fold, Space ticks, Enter opens.
It is a tree with check boxes, not a dropdown menu, because a menu item cannot hold a second control
accessibly. On a phone it is the sheet the board's filters use already.

**Managing projects.** "New project" is in the picker under each department the reader may manage,
and on the department board's own menu. Rename, describe and archive are on the project board's menu.
There is no separate page.

## Order

1. The operator approves this spec and answers the open questions.
2. Spec 013's wording changes land on `feat/todo-calendar`. They are text only and do not hold up its
   release.
3. The calendar release reaches `main`.
4. The build starts from `main` on `feat/todo-projects`, in the units of [tasks.md](tasks.md), each
   with its own pull request into that branch.

Starting before step 3 is possible but costs a second pass: both change `board-switcher.tsx`,
`board-route.ts`, `assignment.ts`, `departments-api.ts`, the member routes and the board walk's view,
and the privacy half of this spec has nothing to test against on `main`.

## Risks

| Risk | Answer |
|---|---|
| A private project's name leaks through a surface nobody listed | SC-004's test uses a distinctive name and walks every route in the gateway's route table, so a new route fails it until it is classified |
| A write path forgets the project | One module owns the rule; SC-003 drives every writer; boot repairs and logs |
| A ref reaches a privacy or scope check unsplit | One function splits refs before every gate; a test sends a ref to each route that takes one, as a marked, a scoped and an open session |
| The picker is slower to use than today's menu | Pressing a row still switches at once; ticking is optional. The journeys count clicks (SC-001) |
| The calendar branch changes again before the build | The references are re-pinned in the first task |

## Project Structure

```text
packages/hundredfold/src/work-items/
  projects-schema.ts  projects.ts  project-membership.ts  project-filter.ts  project-ref.ts
packages/hundredfold/src/gateway/projects-api.ts  project-ref-request.ts
packages/hundredfold/src/accounts/member-projects.ts
packages/web/src/lib/project-api.ts
packages/web/src/lib/board-scope.ts
packages/web/src/hooks/use-projects.ts
packages/web/src/routes/todos/board/scope-picker/
packages/web/src/routes/todos/board/board-tab-view.tsx
packages/web/src/routes/todos/projects/       # chip, badge, picker, dialogs
docs/projects.md
```
