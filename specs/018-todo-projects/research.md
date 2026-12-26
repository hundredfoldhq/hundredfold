# Research: projects inside departments

Decisions, with what was rejected and why. Line references are on `main` at 754e44d1e.

## R0. What changed between the first version and this one

The first version was written on 2026-12-15, hours before the calendar reached `main`. Read again on 2026-12-23:

| What `main` has now | What changed here |
|---|---|
| A Department filter that takes several departments, on every board that can | Several projects are a filter beside it, and not a new kind of board chosen with tick boxes (R5). One of two new board kinds, the `~` links, the `board` list parameter and the tick-box picker are gone |
| The calendar: it names and colours the board of everything on it | It names the project too (FR-032, R11) |
| A scheduler that follows a person's own written rules, and is told no board | It is told the board and the project (FR-033, R11) |
| Repeats that make their Todos under a Todo | Those take the project from it, and hold none (FR-015) |
| Personal agents, started on a personal board's Todos | Story 5 said nothing could be started there |
| Sessions that have read something private write as others do | The rows about refused writes are gone, with their module |
| No quick capture; the product says "agent" where it said "employee" | Wording |
| A tool manifest at 4,960 tokens, still with no headroom | Counted again: still no token added |

The data model, the rule that keeps it right, refs, and privacy on the department did not change.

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

The tool manifest is at its ceiling: 4,960 of 4,960 tokens for the Pi wrapper
(`mcp/__tests__/tool-manifest-budget.test.ts:11` and `:388`; 4,959 when the build started). A `project` string on the four Todo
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

## R5. A project is a board; several projects are a filter

**Decision**: one project has a board, in the title menu under its department. Several projects are ticked
in a Project filter, which sits beside Department and works the same way.

The first version made "several projects" and "several departments" boards of their own, ticked in the
title menu. It rejected a filter for two reasons:

- *It cannot show projects from two departments.* It can now: on Everything, as several departments do.
- *Filters are remembered and follow the reader from board to board, so a forgotten one would hide
  Todos on the next board.* `main` settled this for departments: a department's board never applies a
  Department filter. The same rule holds here. A department's board applies only the projects that are its
  own, and shows the chip when it does.

What the filter gives over the tick boxes: one way to choose several of something and not two; "is not";
the phone's sheet, links and memory without new code; and room for a mix that the first version had to refuse.

**Rejected**: only a filter, with no board per project. A project then has no short link, no place in the
menu, and "New Todo" does not know where to start.

## R6. What a board shows lives in links and tabs, not on the gateway

**Decision**: the link holds the board and its filters, and a tab of its own keeps them. One tab for each
combination of board, departments and projects, built like the sub-Todo board's tab
(`routes/chat/layout/tab-kind.ts:26`).

**Rejected for now**: named boards saved on the gateway. They need an owner, sharing, privacy and
a screen to manage them. A pinned tab covers the operator's own use and a link covers sharing.

## R7. Ids keep the department's prefix

**Decision**: no change. An id never changes after creation (`work-items/migrate.ts`, the
immutable-id trigger) and a Todo may change project often, so a project prefix would be wrong as
soon as it did. There are also only so many three-letter prefixes.

## R8. Assignment does not pull a Todo out of its project

On an instance without a fixed list of departments, assigning a Todo moves it to the assignee's
department (`work-items/assignment.ts:98`). With projects, that would silently undo a person's
filing each time work is delegated across departments.

**Decision**: a Todo in a project stays in its department when assigned, as one in a scoped
department already does. A Todo in no project follows its assignee as today.

## R8a. Boards match through the root

Today a department board with "Show sub-Todos" on matches each sub-Todo's own department, while
privacy, members' boards and scoped sessions all go by the root's. A project can only go by the root.
With both rules on one board, a Website sub-Todo assigned to Growth would be on Website's board and
missing from Platform's.

**Decision**: every board goes by the root, with the `rootDepartment` filter the list route has. A sub-Todo in another department than its root therefore
moves from that department's board to its root's when "Show sub-Todos" is on. The `department` filter
that tools and the board's Department chip use keeps its meaning.

## R9. Older builds and rollback

**Decision**: additive tables, which older builds ignore. An older build can move a Todo to
another department and leave its membership behind, so boot repairs instead of refusing: rows whose
Todo is no longer a root, or whose project is in another department, are dropped and the count is
logged. Reads also check that the two agree, so a stale row never shows in between.

## R10. What a several-project column costs

A column is one query with an exact count (`packages/web/src/routes/todos/board/use-board.ts:117`
onward). Refs become one `OR` inside that query and not one query each, so ticking 20 projects
makes as many requests as ticking one. SC-007 sets the limit and the plan has a benchmark.

## R11. What the calendar does with a project

**Decision**: it says the project's name wherever it says the board's, and tells the scheduler both.

The scheduler is the stronger half. A person writes rules in their own words ("Deep work in the
morning"), and a run applies them by judgement. Today it is given titles, estimates and deadlines
(`calendar/runs/context.ts:24`), and neither board nor project, so "Website before 11:00" cannot be
followed however it is written. Two names per Todo fix that with no setting and no change to the placer.

**Rejected**: a colour per project. The colour says whose board it is (`docs/design/hero-theme/CALENDAR-LOOK.md`), there
are five shared hues, and two boards share one already past that.

**Rejected for now**: work hours or a daily cap per project. A Todo and a repeat each have their own
schedule and cap. A default taken from the project would need a settings screen, a rule for what a move
between projects does to a Todo already planned, and a place in the placer. The written rule covers the case
until somebody finds that it does not.

**Rejected**: filtering the calendar by project. It has no filter by board either, and hiding planned work on a
calendar makes a full day look free.
