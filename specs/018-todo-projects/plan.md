# Implementation Plan: Projects inside departments, and boards at any scope

**Branch**: `spec/todo-projects` | **Date**: 2026-12-15, revised 2026-12-23 | **Spec**: [spec.md](spec.md)

**Status**: approved on 2026-12-24; being built on `feat/todo-projects`.

## What exists today

Re-pinned on `main` at c3ff74948, where the build starts. Paths are under `packages/`.

| `path:line` | What it is | Used how |
|---|---|---|
| `hundredfold/src/work-items/migrate.ts:70` | `work_items`, whose shape is verified at boot | Not touched (R1) |
| `hundredfold/src/work-items/migrate.ts:315` | `departments(slug, prefix, created_at)` | Projects reference it |
| `hundredfold/src/work-items/migrate.ts:329` | Trigger: a Todo id never changes | Why projects get no prefix (R7) |
| `hundredfold/src/work-items/migrate.ts:517`, `:580`, `:812` | How an additive table is registered, created and checked | The two new tables join here |
| `hundredfold/src/work-items/sprints-schema.ts:32`, `:47`, `:61` | Membership held by the root, its boot check, its OR filter | The pattern followed |
| `hundredfold/src/work-items/board-of.ts:7` | `boardOfTodo`: the root's department | Unchanged: the unit of roles and privacy |
| `hundredfold/src/work-items/departments.ts:92`, `:146`, `:171` | Department rows with counts; boot repair; a sub-Todo's department | Rows gain projects; the repair is the model for ours |
| `hundredfold/src/work-items/department-archive.ts:13` | Archived: no new Todos, nothing else changes | The same meaning for a project |
| `hundredfold/src/work-items/assignment.ts:98` | `departmentAfterAssignment` | One more case: in a project, stay (R8) |
| `hundredfold/src/work-items/reparent.ts:317` | `reparentWorkItem` | Settles the project |
| `hundredfold/src/work-items/store.ts:383`, `:625`, `:700`, `:889`, `:999` | Create, the root-department condition, list, and the two edits | Extended |
| `hundredfold/src/gateway/work-item-standing.ts:20` | `mayRetagTodo`: operator, creator or assignee | Who may change a project (P8) |
| `hundredfold/src/gateway/department-scope/gate.ts`, `createInDepartment` | Puts a scoped session's create in its own department | Keeps the project |
| `hundredfold/src/gateway/work-item-department-move-api.ts:59`, `:185` | Who counts as the operator asking; the move route | Takes refs; a move within the department opens to whoever may change the Todo's labels |
| `hundredfold/src/gateway/work-item-query.ts:157`, `:290` | Reads `department`, one value, and the `is.` / `not.` filters | `department` takes a ref; the filters gain `project` |
| `hundredfold/src/work-items/list-match-filters.ts:10` | The multi-value filters as SQL | One more field, matched through the root |
| `hundredfold/src/gateway/work-item-payload.ts:210`, `:353` | Compact and full payloads | Gain `project` |
| `hundredfold/src/gateway/control-plane-routes.ts:54` | Routes only the operator may call | Gains the project writes |
| `hundredfold/src/gateway/department-scope/rules.ts:101`, `:148` | Route table for scoped sessions; unlisted routes are refused | Every new route is classified |
| `hundredfold/src/accounts/schema.ts:27` | `board_members`, keyed on user and department | Unchanged (FR-040) |
| `hundredfold/src/accounts/member-reads.ts:51` | A member's board list, by root department | Takes refs into that department |
| `hundredfold/src/calendar/privacy/readable.ts:205` | `Visibility`: what a reader may see | Asked about a project's department |
| `hundredfold/src/gateway/private-mark-recorder.ts:136` | Marks a session that received private content | Learns the project answers |
| `hundredfold/src/board-walk/board.ts:159`, `board-render.ts:72` | A Todo as the board walk reads it | Names the project |
| `hundredfold/src/board-hooks/payload.ts:58` | The hook payload's Todo | Gains `project` |
| `hundredfold/src/shared/board-hooks-config.ts:40` | Hook match fields | Not extended: nobody has asked (Principle V) |
| `hundredfold/src/apps/host/todos.ts:37` | A custom app's Todo verbs. They call the store, not a route | Takes no refs: a name with a colon that is no department is refused |
| `hundredfold/src/mcp/work-item-tools.ts:159`, `:231`, `:271`, `:503`, `:733` | List, search, create, move, list departments | Accept refs, same schemas |
| `hundredfold/src/mcp/__tests__/tool-manifest-budget.test.ts:11`, `:388` | Ceiling 4,960; Pi at 4,959 | No headroom (R4) |
| `web/src/routes/todos/board/board-route.ts:10`, `:26`, `:36` | `BoardId`, link to board, board to key | One new kind |
| `web/src/routes/todos/board/board-switcher.tsx:50` | The title menu | Projects beneath their department |
| `web/src/routes/todos/board/use-board.ts:43`, `:82`, `:180` | Board to query; which filters a board sends; its cache key | Extended |
| `web/src/lib/todo-filter-params.ts:9`, `web/src/routes/todos/filter-fields.tsx`, `filter-bar.tsx`, `todo-filter-sheet.tsx` | The filter fields, their choices (already in groups), chips and phone sheet | One more field |
| `web/src/routes/todos/board/use-board-department.ts` | The Department chip on a department's board | The pattern for both chips on a project's board |
| `hundredfold/src/calendar/series.ts:41`, `series-schema.ts:84` | A repeat's template; its board, through its parent when it has one | The template keeps a project |
| `hundredfold/src/calendar/board-hues.ts:64`, `:83`, `runs/context.ts:24` | The board of each calendar row; what a scheduler run is told of a Todo | Name the project; the run is told the board too |
| `web/src/routes/chat/layout/core-tab-ids.ts:7`, `tab-kind.ts:34` | `todo-board:` tabs | The model for `board:` tabs |
| `web/src/routes/todos/new-todo-dialog.tsx:44`, `task-page/props-rail.tsx:47` | Department in the create form and on the Todo page | Gain a project beside it |

**Found and rejected**: the closed pull request 95 (`feat/projects-grouping`): its registry of YAML
files and its Projects page. What carries over is in
[changes-to-other-specs.md](changes-to-other-specs.md).

## Summary

Two additive tables hold projects and which root Todo is in which. One module owns the rule that a
Todo's project is in its root's department, and every write that could break it calls that module in
its own transaction. A `department:project` ref extends the `department` values that tools, routes
and links take already. A project gets a board of its own, listed under its department in the title
menu, and Project becomes one more board filter. The calendar names it wherever it names the board.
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
| P5 | A project is a board; several projects are a filter, beside the Department filter `main` has | R5 |
| P6 | What a board shows lives in links and tabs | R6 |
| P7 | Assignment does not move a Todo out of its project | R8 |
| P8 | Moving a Todo between projects needs the rights to change its labels (`mayRetagTodo`). Moving it between departments is unchanged | Within a department nothing changes about who can read or run it |
| P9 | A link to an unknown project says so, and a filter of unknown projects shows nothing. Neither shows Everything | Showing other Todos than asked looks like data loss |
| P10 | Members get a project's board and the department's | They have no filter bar today, and their list route is per department |
| P11 | Boards match through the root, sub-Todos included | R8a |
| P12 | Events hold project ids, never names | A Todo's history moves with it, off private boards too |
| P13 | The calendar and the scheduler are told a project's name. Placing, colour and work hours do not use it | R11 |

## Design notes

**Writes.** `project-membership.ts` has `settleProject(db, item, next)`, called by create, edit,
assign and reparent. SC-003's test drives each of those writes over random trees and checks the rule
after each one.

**Refs.** `gateway/project-ref-request.ts` runs first on the routes that take refs and leaves a plain
department and a project behind it (contracts/http.md). 013's and 005's gates stay as they are, apart
from the modules named in [changes-to-other-specs.md](changes-to-other-specs.md).

**Reads.** `project-filter.ts` turns refs into one SQL condition, which the `project` filter field and a
project board use. The web asks the list route once per column, as now.

**Privacy.** Each place a project's name can appear is on a list the privacy test walks: the project
routes, department rows, Todo payloads, trees, search, the hook payload, the board walk's view, the
brief, live frames, `project_changed` events, calendar rows and changes, a scheduler run's context, and the
errors that list a department's projects. A session's broad listings leave private departments' projects out, because reading one marks the
session for life.

**Switcher and filter.** The title menu keeps its order and gains projects, folded beneath each department
except the one that is open, and a box to type a name. A row with a fold button beside it is two controls, so
the menu becomes a tree: arrow keys move, Right and Left unfold and fold, Enter opens. On a phone it is a sheet.
The Project filter is a `FieldSpec` with one group per department, drawn by the panel every other field
uses, on desktop and phone. It shows once the instance has a project.

**Managing projects.** "New project" is in the title menu under each department the reader may manage,
and in the Todo page's project picker. Rename, describe and archive are on the project board's menu.
There is no separate page.

## Order

1. Done on 2026-12-24: the operator approved this spec. Merging it also makes spec 013's wording
   changes, which are in the same pull request.
2. The build starts from `main` on `feat/todo-projects`, in the units of [tasks.md](tasks.md), each
   with its own pull request into that branch.

Both things the first version waited for are on `main`: the calendar, and a board filter that takes several
values.

## Risks

| Risk | Answer |
|---|---|
| A private project's name leaks through a surface nobody listed | SC-004's test uses a distinctive name and walks every route in the gateway's route table, so a new route fails it until it is classified |
| A write path forgets the project | One module owns the rule; SC-003 drives every writer; boot repairs and logs |
| A ref reaches a privacy or scope check unsplit | One function splits refs before every gate; a test sends a ref to each route that takes one, as a marked, a scoped and an open session |
| The title menu gets long with many projects | Departments start folded, and typing finds a name. The journeys count clicks (SC-001) |
| The filter row is fuller: at 1440px with the sidebar open it is on two lines already | The Project chip shows only when there is a project. Screenshots at both widths are part of unit C |
| The calendar's code moves fast: 17 pull requests in its first eight days on `main` | The references are re-pinned in the first task, and unit H is small and separate |

## Project Structure

```text
packages/hundredfold/src/work-items/
  projects-schema.ts  projects.ts  project-membership.ts  project-filter.ts  project-ref.ts
packages/hundredfold/src/gateway/projects-api.ts  project-ref-request.ts
packages/hundredfold/src/accounts/member-projects.ts
packages/web/src/lib/project-api.ts
packages/web/src/hooks/use-projects.ts
packages/web/src/routes/todos/board/board-switcher/     # the menu as a tree
packages/web/src/routes/todos/board/board-tab-view.tsx
packages/web/src/routes/todos/projects/       # chip, badge, picker, dialogs
docs/projects.md
```
