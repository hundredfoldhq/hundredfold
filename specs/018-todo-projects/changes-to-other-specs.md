# Changes to other specs

Read against spec 013 on `feat/todo-calendar` at 57709c0f9, spec 017 on `spec/memory-stores` at
ecef27d91, and spec 005 on `main`. At that point spec 013's privacy work (its streams B1, B2, B2a
and B3) was already merged into `feat/todo-calendar`, but not into `main`.

## Spec 013 (calendar): wording only, no code

The private setting, personal boards, employee grants, session marks and the write refusals are
all keyed on a department, through the Todo's root. That stays right, because a project never
leaves its department and has no privacy of its own (spec FR-042).

| Where in 013 | Today | Becomes |
|---|---|---|
| spec.md, Terms, **Board** | "A board is also what other products call a project; there is no project layer inside boards (Q7)." | "In this spec a board is a department. Projects group Todos inside one (spec 018). They carry no roles and no privacy of their own." |
| spec.md, Story 11, first paragraph | "A board is the project: the operator keeps "House move" as a private board of its own." | "The operator keeps "House move" as a project on their personal board, or as a private board of its own when others share it." |
| spec.md, **FR-073** | Lists what a non-member never finds | Add: "or of its projects: their names, descriptions and existence" |
| spec.md, **FR-076** | "Users MUST be able to create boards of their own for their projects" | "Users MUST be able to create boards of their own for work they share with chosen people". The rest of FR-076 is unchanged |
| spec.md, Clarifications, follow-up Q7 | The answer stands alone | Keep it as the record, and add: "Superseded on 2026-12-14: the operator asked for projects inside departments (spec 018). Any board can still be private; a project cannot be, on its own." |
| plan.md, Call C16 | "users may create boards for their projects" | "users may create boards of their own" |

**Checked, and not changed:**

- **FR-070** (a personal board's Todos are never dispatched): projects on it inherit this.
- **FR-075** (one personal board per user): it stays a department, with projects inside it.
- **FR-077, FR-078, FR-079** (telling, marking and refusing sessions): a mark names a department.
  Reading a private department's projects marks the session, like reading its Todos. A listing of
  all departments leaves them out, as FR-073 has it for Todos, so nothing is marked by accident.
- **Calls C29, C30, C33**, the `board_privacy`, `board_employee_grants`, `session_requesters` and
  `session_private_marks` tables, and the private board mock-up.
- The calendar's screens, scheduler and Google sync. None of them reads a project.

**The answers the request asked for:**

- *Does the private flag sit on a project, a department, or both?* On the department.
- *Is the personal board a department with projects inside it?* Yes. "House move" becomes a
  project there.
- *Must 013 wait?* No. Its release does not depend on this spec, and this spec builds on it.

**If the operator chooses a private setting per project** (open question 1), 013 changes a lot:
20 gateway modules on that branch read or write the private setting by department, and three of
its tables are keyed on it. The 013 release should then be held until the change is designed.

## Spec 017 (memory stores): nothing changes

- Stores stay one per department, one per user, and the company store.
- A session's store is still resolved from its Todo's board, which is the root's department. A
  Todo in a project resolves to the same store as its neighbours.
- 017 already lists "Stores for projects inside a department" as out of scope. Keep that line.

Why not per project: a store separates who may read. Projects do not, so a store each would split
what a department knows without protecting anything, and moving a Todo between projects would
strand its memories.

## Spec 005 (department scoping): nothing changes

D1 says "Departments, not a new project concept" for confining employees. That holds: projects
confine nobody (FR-041).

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
