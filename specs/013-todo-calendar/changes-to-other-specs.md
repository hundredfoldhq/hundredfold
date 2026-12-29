# What the personal department changes in other specs

Read against spec 018 (projects) on `spec/todo-projects` at cdc70a07f and spec 017 (memory stores) on
`spec/memory-stores` at ecef27d91. Spec 018 has since made the changes asked of it below, and its six to this
spec. Spec 017 is open. Calls C78 to C97 are in [plan.md](plan.md), the design
in [personal-department.md](personal-department.md). Neither spec has to wait for this one.

## Spec 018 (projects)

Its main rule holds and this relies on it: the private setting is on the department, and a project
never carries privacy of its own. A personal department is a department, so it holds projects as 018 says
(FR-043), and its agents see all of them.

| Where in 018 | Today | Becomes |
|---|---|---|
| spec.md, Story 5, scenario 1 | "its Todos are dispatched by any route, **Then** nothing starts, exactly as for any Todo on that board" | "…**Then** only that personal department's own agents can be started, as for any Todo on that board" |
| spec.md, FR-043 | "FR-070 and FR-075 of spec 013 apply to them unchanged" | Drop "unchanged" |
| changes-to-other-specs.md, "Checked, and not changed", FR-070 | "a personal board's Todos are never dispatched" | "are dispatched only to that department's own agents (spec 013, call C83)" |
| The same list, "Calls C29, C30, C33" | Not changed | C78 amends C29, C30 and C33 for a second owner account. Nothing in 018 depends on it, as it asks `Visibility` |
| spec.md, FR-006 | Assigning a top-level Todo in a project does not change its department | Holds. C83 adds the same for any Todo given to a personal agent, in a project or not |
| The note to FR-077 and FR-078 | "a mark names a department" | Holds. The projects of a personal department come under C84 with its Todos |

### Its six wording changes to this spec

All six still stand, and they stay 018's to make when it is agreed. Four touch nothing proposed here: the
**Board** term, FR-076, the Q7 answer, and call C16 in research.md. Two meet text that this proposal also amends, and
both edits apply:

- **Story 11, first paragraph** ("House move" as a project or a board of its own). Both are right for a personal
  employee: it sees the project because it is on the personal board, and the shared private board because its
  person is on it. The difference matters more now, since what it reads on the shared one it may not pass on. Worth a
  sentence there.
- **FR-073** (a non-member finds no project names either). The proposed note on that requirement is about who is a
  member. It goes after 018's addition.

## Spec 017 (memory stores)

The personal store is the personal board's store, so a personal agent's store is its person's, by rule 4 of
FR-004. Four things change, all in its phase 3, which has not started.

| Where in 017 | Today | Becomes |
|---|---|---|
| spec.md, FR-003 | An owner's grant of an agent on their personal board is also the grant on their personal store | The personal department's own agents may read it. A grant made before still counts |
| spec.md, FR-005a and FR-008; plan M16 | A private store the session may read is not recalled until it is named, because marking a session at its start would stop it messaging anyone | For a personal agent it is recalled by default. Its sessions carry that mark from the start, and the mark no longer stops them messaging (C84), so the reason for M16 is gone for them, and for them only |
| spec.md, FR-011 and the edge case on replies | A reply, message, spawn or delegation from a marked session marks the receiver | Except the personal board's mark, which never travels with what that board's own agents say (C84) |
| spec.md, SC-005 and Story 4, scenario 4 | A session that read a personal store is refused a message or delegation to a non-member | The same for every session but a personal agent's. For those the test is: a message is allowed, and a company write, another department's, a shared note and a state file are refused |

Not changed:

- **FR-015.** A marked session writes to its private store only. A personal agent therefore never writes to
  the company store. Company memory is a standing place that everyone reads, like a shared note.
- **Deposits** (FR-012 to FR-014). Any session acting for the person may still file something for them.
- **FR-036**, `@<agent>` in a connector message. It would be the natural way to reach a personal agent from a
  phone, but every connector is refused one today. Whether the person's own may is open: spec 017, plan Q5.
- **A board member's agent** (C93) has no memory tool in the first version, so neither it nor anything it starts
  reads or writes a store. When phase 3 is built it may read its person's own store, and no other.
- **FR-040.** "The operator" there is the chosen account (C78). Another owner account sees the company store and
  its boards' stores, and not the operator's personal one.

## Spec 005 (department scoping)

Nothing changes. A personal department is not `scoped` or `dedicated`, and can't be made so: scope confines
agents, and these are not confined. A scoped agent still reaches nobody outside its department, so it can
answer a personal agent that gave it work and can't write to one first.

A board member's agent is held more tightly than `scoped` holds anybody, by a list of its own (C92, C93). It uses the
folder that spec 005 gives a scoped department's sessions, with other contents, and not its tool profile, which lists what to leave
out.

## The board members' design (`docs/design/board-members.md`)

Changed in the same pull request: what a member may start, their chats, voice, and who may edit a Todo on a
personal board. Everything else there stands, and a member's own writes on shared boards start nothing, as now.
