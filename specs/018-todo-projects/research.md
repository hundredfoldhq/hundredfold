# Research: projects inside departments

Decisions, with what was rejected and why. Line references are on `main` at b5320883d unless a
row says *calendar*, which is `feat/todo-calendar` at 57709c0f9.

## R1. A project is a row, not a file

**Decision**: two new tables. People make and rename projects in the app, as they do sprints.

**Rejected**: a YAML file per project, as the closed pull request 95 had. Files suit what an
operator configures by hand (working directories, skills). A project here has a name and a
description, members of a department make them, and a row can be checked in the transaction that
files a Todo.

**Rejected**: a column on `work_items`. The schema verifier refuses any drift in an existing table
(`work-items/sprints-schema.ts:5`), so an older build would refuse to start.

**Rejected**: labels with a special prefix. A Todo can hold many labels, they belong to no
department, and they would leak a private board's project names into the company label list.

## R2. The root holds the project

**Decision**: only a top-level Todo has a membership row, and everything reads it through
`root_id`. Sprints work this way (`sprints-schema.ts:32`), as do the board a Todo belongs to
(`work-items/board-of.ts:7`) and 013's privacy.

**Rejected**: a project per sub-Todo. A tree would then sit on several project boards, and "done
in Website" would stop meaning anything.

## R3. Privacy stays on the department

**Decision**: no private setting on a project.

Weighed against a setting on both:

| | Department only | Department and project |
|---|---|---|
| Work to 013's built code | The modules listed in changes-to-other-specs.md learn that projects exist. No rule changes | Every check that asks about a department must ask about a project too; `board_privacy`, `board_employee_grants` and `session_private_marks` are keyed on the department (*calendar*) |
| When it goes wrong | A project shows to its department, who could see its Todos already | A missed check shows private Todos to the department |
| Moving a Todo between projects | Never a privacy change | Can be one, so each move needs 013's owner and confirmation rules |
| Counts on a department board | True for every reader | Differ by reader, or reveal that something is hidden |
| What the operator cannot do | Hide one project from people on the same board | Nothing |

What the last row loses has a working answer: a private board, with its own members. It costs
moving the Todos there.

**Can it be added later?** Yes. Membership and privacy are separate tables, and every read already
goes through one visibility check. Nothing here makes it harder.

## R4. One `department:project` form everywhere, and no new tool parameter

The tool manifest is at its ceiling: 4,760 of 4,760 tokens for the Pi wrapper
(`mcp/__tests__/tool-manifest-budget.test.ts:11` and `:367`). A `project` string on the four Todo
tools that need it would have to be paid for by cutting something else.

**Decision**: the existing `department` values also accept a ref, `platform:website` or
`platform:-`. That is rung 1 of the Footprint Ladder: no new tool, no new parameter, no token.
`list_departments` returns each department's projects with their refs, so the form is taught by an
answer the agent already reads. The same form is the board's link, so there is one grammar.

**The separator is a colon** because a department slug cannot hold one: the gateway's pattern allows
letters, digits, `.`, `_` and `-` (`gateway/departments-api.ts`, `SLUG`).

**Rejected**: a dot. Departments may have dots in their names, so a department `platform.website` and
a project Website in Platform would share a ref, and one registered later from an org file would
change what existing links mean.

**Rejected**: `platform/website`. A slash is encoded in a path segment, and some proxies refuse
the encoded form.

**Rejected**: a new `list_projects` tool (rung 5).

**The cost**: an open instance accepts any text as a new department today, a colon included. It no
longer does. A name that already has one keeps working. This also means a mistyped ref is always an
error, where a mistyped department still makes one, as today.

**Refs never reach the checks.** Privacy, private marks and department scoping compare department
text. A ref that got that far would be refused on a private board, or skip a check on a personal
one. So one function splits refs before any of them runs.

## R5. A scope is projects or departments, never a mix

**Decision**: as the operator put it: "exactly one of". It also keeps the title and picker simple.
A several-project scope may cross departments (spec A3), because the query is the same.

**Rejected**: treating projects as a filter on a department board. It cannot show projects from
two departments, and filters are remembered per browser and follow the reader from board to board
(`packages/web/src/routes/todos/board/use-board-filters.ts:17`), so a forgotten filter would hide
Todos on the next board.

## R6. Scopes live in links and tabs, not on the gateway

**Decision**: the link holds the whole scope, and a tab of its own keeps it. One tab per scope,
built like the sub-Todo board's tab (`routes/chat/layout/tab-kind.ts:24`).

**Rejected for now**: named boards saved on the gateway. They need an owner, sharing, privacy and
a screen to manage them. A pinned tab covers the operator's own use and a link covers sharing.

## R7. Ids keep the department's prefix

**Decision**: no change. An id never changes after creation (`work-items/migrate.ts`, the
immutable-id trigger) and a Todo may change project often, so a project prefix would be wrong as
soon as it did. There are also only so many three-letter prefixes.

## R8. Assignment does not pull a Todo out of its project

On an instance without a fixed list of departments, assigning a Todo moves it to the assignee's
department (`work-items/assignment.ts:89`). With projects, that would silently undo a person's
filing each time work is delegated across departments.

**Decision**: a Todo in a project stays in its department when assigned, as one in a scoped
department already does. A Todo in no project follows its assignee as today.

## R8a. Boards match through the root

Today a department board with "Show sub-Todos" on matches each sub-Todo's own department, while
privacy, members' boards and scoped sessions all go by the root's. A project can only go by the root.
With both rules on one board, a Website sub-Todo assigned to Growth would be on Website's board and
missing from Platform's.

**Decision**: every board goes by the root. A sub-Todo in another department than its root therefore
moves from that department's board to its root's when "Show sub-Todos" is on. The `department` filter
that tools use keeps its meaning.

## R9. Older builds and rollback

**Decision**: additive tables, which older builds ignore. An older build can move a Todo to
another department and leave its membership behind, so boot repairs instead of refusing: rows whose
Todo is no longer a root, or whose project is in another department, are dropped and the count is
logged. Reads also check that the two agree, so a stale row never shows in between.

## R10. What a several-part column costs

A column is one query with an exact count (`packages/web/src/routes/todos/board/use-board.ts:64`
onward). Parts become one `OR` inside that query and not one query each, so a board of 20 parts
makes as many requests as a board of one. SC-007 sets the limit and the plan has a benchmark.
