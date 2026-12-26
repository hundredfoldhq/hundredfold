# Changes to other specs

Read against spec 013 and spec 005 on `main` at 754e44d1e, checked again at c3ff74948, and spec 017 on `spec/memory-stores` at
ecef27d91.

## Spec 013 (calendar): no change to its rules or tables

The private setting, personal boards, personal agents and session marks are all keyed on a department,
through the Todo's root. Those rules stay right, because a project never leaves its department and has no
privacy of its own (spec FR-042). 013 changes some wording, and the projects build extends some of its modules.

### Wording, in this pull request

The first version of this spec left these for the calendar's owner to make after approval. 013 is on
`main` now, so they are here, and reach `main` with this spec or not at all.

| Where in 013 | Before | Now |
|---|---|---|
| spec.md, Terms, **Board** | "A board is also what other products call a project; there is no project layer inside boards (Q7)." | "In this spec a board is a department. Projects group Todos inside one (spec 018). They carry no roles and no privacy of their own." |
| spec.md, Story 11, first paragraph | "A board is the project: the operator keeps "House move" as a private board of its own." | "The operator keeps "House move" as a project on their personal board, or as a private board of its own when others share it." |
| spec.md, **FR-073** | Lists what a non-member never finds | Adds: "or of its projects: their names, descriptions and existence" |
| spec.md, **FR-076** | "Users MUST be able to create boards of their own for their projects" | "Users MUST be able to create boards of their own for work they share with chosen people". The rest of FR-076 is unchanged |
| spec.md, Clarifications, follow-up Q7 | The answer stands alone | Kept as the record, with: "Superseded on 2026-12-14: the operator asked for projects inside departments (spec 018). Any board can still be private; a project cannot be, on its own." |
| research.md, Call C16 | "users may create boards for their projects" | "users may create boards of their own" |

013's own [changes-to-other-specs.md](../013-todo-calendar/changes-to-other-specs.md) asked for edits here. They are
made: Story 5 scenario 1 and FR-043 (a personal board's Todos start that person's own agents), and the
list below.

### Code, as part of the projects build

One rule keeps this small: a ref is split into a department and a project before any of these checks
runs (contracts/http.md, "One place splits refs"). They go on comparing plain departments.

**What projects add to the calendar**

| Module, under `packages/hundredfold/src` | What the build does |
|---|---|
| `calendar/series.ts`, `calendar/series-routes.ts` | The template keeps `projectId`, and occurrences take the project; with a parent there is none (FR-015). No table change |
| `calendar/board-hues.ts` (`withBoards`, `boardOfTodo`), `calendar/schedule-reply.ts` | The project beside each board they name (FR-032) |
| `calendar/runs/context.ts` | Board and project names on each Todo (FR-033). Today it gives neither |
| `packages/web/src/routes/calendar/`: `detail/block-detail.tsx`, `agenda/rows.tsx`, `grid/row-card.tsx`, `grid/event-card.tsx`, `grid/strip-chips.tsx`, `lists/` | Say the project after the board (FR-032) |
| `packages/web/src/routes/calendar/series/` | Project beside Board in the repeat's form, hidden when it has a parent |

**What keeps project names private**

| Module, under `packages/hundredfold/src` | What the build does |
|---|---|
| `calendar/privacy/readable.ts:290`, `namedBoards` | Counts the departments of `is.project` as named |
| `calendar/privacy/feed.ts`, `todosNamed` | Learns `project` frames |
| `gateway/private-read-rules.ts:59` | `/api/departments` stops being `no-content`; the project routes are classified |
| `gateway/private-mark-recorder.ts:136` | Learns project ids |
| `gateway/project-brief.ts`, `gateway/todo-dispatch.ts`, `gateway/api.ts` (delegations) | A chat given a private board's project in its brief is marked with that board as it is given it (013 FR-078, spec FR-014). The rule is 013's; the brief is a new way to receive its content |
| `gateway/work-item-payload.ts:53`, `visibleEvents` | Looks up project names for the reader |
| `accounts/member-serialise.ts:435` | Lists `project_changed` |
| `apps/host/todos.ts` (custom apps, spec 022, on `main` since this plan was written) | Refuses a name with a colon that is no department, and makes nothing. The rows an app lists name no project |
| `gateway/held-router.ts`, `gateway/held/todos.ts` | Take refs, split before them, into the boards the person holds |

**No edit, but a test**

| Module, under `packages/hundredfold/src` | What the test shows |
|---|---|
| `gateway/api.ts:1058` and `gateway/todo-board-move.ts` (the board-change rule) | A move between two projects of one private board is not a board move, and a personal board's "only its owner" check still runs |
| `calendar/privacy/dispatch-refusal.ts` | A Todo in a project on a personal board starts its person's own agents and no others |
| `calendar/privacy/calendar-replies.ts` | A row withheld from a reader names no project |
| `accounts/member-calendar-routes.ts` | Series writes check the member's role on the board, with the ref split before that |
| `calendar/google/links.ts`, `calendar/google/boards.ts` | A Google event made into a Todo goes to a department and to no project in this version. These routes do not split refs, so a project ref fails their own board check |
| `calendar/hooks/payload.ts` | Its payload names no project |
| `calendar/runs/fingerprint.ts` | Filing a Todo leaves the fingerprint as it was |

The first version of this table had two rows for `gateway/private-mark-rules.ts`. That module is gone: a session
that has read something private now writes as any other does, and its mark decides only who may read it.

### Checked, and not changed

- **FR-070, FR-083, FR-084** (a personal board's Todos start only its person's own agents): projects on it
  inherit this.
- **FR-075** (one personal board per user): it stays a department, with projects inside it.
- **FR-077 to FR-079, FR-085** (telling and marking sessions, and what a person's own agent may pass on): a mark
  names a department. Reading a private department's projects marks the session, like reading its
  Todos. A listing of all departments leaves them out, as FR-073 has it for Todos, so nothing is
  marked by accident.
- **FR-080 to FR-082** (several owner accounts): projects ask `Visibility` like everything else.
- **FR-095 to FR-100** (board members' agents): the list of what they may do gains no tool.
- The `board_privacy`, `board_employee_grants`, `personal_employees`, `session_requesters` and
  `session_private_marks` tables, and the private board mock-up.
- The placer, repair, and Google sync. None of them reads a project.

**The answers the request asked for:**

- *Does the private flag sit on a project, a department, or both?* On the department.
- *Is the personal board a department with projects inside it?* Yes. "House move" becomes a
  project there.
- *Must 013 wait?* No. It is released.

**If the operator chooses a private setting per project** (open question 1), much of 013's privacy work is
opened again: each check that asks `isPrivateBoard` or `Visibility` about a department would have to ask about a
project too, personal agents' reach included, and three of its tables are keyed on the department. It
would need a design of its own.

## Spec 017 (memory stores): nothing changes

- Stores stay one per department, one per user, and the company store.
- A session's store is still resolved from its Todo's board, which is the root's department. A
  Todo in a project resolves to the same store as its neighbours.
- 017 already lists "Stores for projects inside a department" as out of scope. Keep that line.

Why not per project: a store separates who may read. Projects do not, so a store each would split
what a department knows without protecting anything, and moving a Todo between projects would
strand its memories.

## Spec 005 (department scoping): no rule changes

D1 says "Departments, not a new project concept" for confining agents. That holds: projects
confine nobody (FR-041).

Its gate changes in one place. `gateway/department-scope/gate.ts`, `createInDepartment`, replaces whatever department a scoped
session names with its own, which would drop a project without a word. It keeps the project when the
ref is into the session's department, and refuses any other project ref as unknown. The new routes are
classified in `department-scope/rules.ts`.

From the earlier projects work that 005 replaced (closed pull request 95, branch
`feat/projects-grouping`):

| Piece | Used here |
|---|---|
| Membership held by the root, sub-Todos follow | Yes |
| A list filter by project, with a value for "none" | Yes, in the ref form |
| A `project_changed` event | Yes |
| Project chip in the create form, badge on cards, row on the Todo page | Yes, redrawn in Hero |
| A project as a YAML file with working directories, skills and notes | No. Those belong to the department (005). A project is a row that people make in the app |
| A project across departments | No. It belongs to one |
| `dedicated` projects and a project switcher in the status bar | No |
