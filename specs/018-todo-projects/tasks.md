# Tasks: Projects inside departments, and boards at any scope

The operator approved the spec on 2026-12-24.

Units are pull requests into `feat/todo-projects`, which has one pull request to `main`. At most
five units run at once. `[P]` marks a task that can run beside the others of its unit.

| Unit | What | Needs | Wave | Review |
|---|---|---|---|---|
| A | Tables, the rule, refs, filter | approval | 1 | principal |
| B | Routes: projects, Todos, members, scoped sessions, privacy | A | 2 | principal |
| C | Web: project boards, title menu, Project filter | A; B's shapes from contracts/ | 2 | senior |
| D | Web: filing and managing projects | B | 3 | senior |
| E | Agents: tools, brief, board walk, hooks, skill | B | 3 | senior |
| F | Web: boards in tabs | C | 3 | senior |
| H | Calendar: names, repeats, the scheduler's context | B | 3 | senior |
| G | The whole: privacy sweep, journeys, speed, docs | all | 4 | principal |

Every unit: red test first where behaviour changes; only the touched tests while working; the full
suite once at the end, with workers capped; screenshots of every changed screen at 1440×900 and
390×844, light and dark, on the pull request; no internal ids, names or hosts in code, text or images.

## Unit A: storage and the rule (US1)

- [x] T001 Re-pin plan.md's references and the module table in changes-to-other-specs.md on the new
  base, and correct any that moved.
- [x] T002 `work-items/projects-schema.ts`: the two tables, their boot check and the repair
  (data-model.md). Register them in `work-items/migrate.ts`. Test: a database an older build has
  changed boots, and the repair logs its count.
- [x] T003 `work-items/projects.ts`: create (slug making included), rename, describe, archive,
  un-archive, list with counts. Tests: a 40-character name with a clash, "!Urgent", "Été" against
  "été", and a slug whose ref is an existing department.
- [x] T004 `work-items/project-ref.ts`: read a ref as contracts/http.md orders it. Tests: a department
  already registered with a colon, an unknown project, an unknown department, `-`, an archived
  project. A test for each
  row of contracts/http.md's table on names with a colon, boot on a version 1 database and a custom app's create
  among them. The store itself refuses to make such a department, so a caller that skips the routes cannot.
- [x] T005 `work-items/project-membership.ts`: `settleProject` and the `project_changed` event.
- [x] T006 Call it from create and both edits (`store.ts`), assignment (`assignment.ts`, FR-006) and
  `reparent.ts`. One red test per row of data-model.md's table.
- [x] T006a The project in the create and edit fingerprints. Test: same key, other project, conflict;
  a receipt from before the change still replays.
- [x] T007 SC-003: a property test that applies random creates, edits, assignments, moves, reparents
  and detaches, and checks the rule after each.
- [x] T008 [P] `work-items/project-filter.ts`: several refs as one condition, and `project` in
  `list-match-filters.ts`. Tests: one and several, across departments, `-`, "is not", with and without `rootsOnly`,
  and a stale membership row.

**Checkpoint**: the rule holds in the store, with no route or screen changed.

## Unit B: routes (US1, US4, US5)

- [x] T010 `gateway/projects-api.ts` with the routes, roles and errors of contracts/http.md. Add the
  writes to `control-plane-routes.ts`.
- [x] T011 `gateway/project-ref-request.ts`, before every gate, on `POST` and `PATCH /api/work-items`, the
  department move route, both list routes and the held router. The `is.project` / `not.project` filters with
  `unavailable`. Tests: whoever may change labels moves a Todo between projects and not between departments,
  and an agent who may not is refused; a filter whose refs all fail returns nothing, while
  `department=platform:nope` on both list routes is refused; `platfrom:website` makes no
  department; `project_unknown` is word for word the same for an unknown project, an unknown department
  and an unreadable one.
- [x] T012 `project` on compact, full and tree payloads; `projects` on department rows, and on a Todo
  list that names one department.
- [x] T013 Classify every new route in `department-scope/rules.ts`, and keep the project in
  `department-scope/gate.ts`. Tests: a scoped session's create with its own department's ref lands in the
  project; a scoped session's answers for another department's project, an unknown project
  and an unknown department are identical.
- [x] T014 [P] `accounts/member-projects.ts` and refs on the member board routes. Tests per role, and
  for a member's own agent.
- [x] T015 Project reads and errors go through spec 013's visibility check, and the mark recorder
  learns the project answers. Tests: FR-042, US5 scenarios 1 to 3 (a
  person's own agent among them, through `GET /api/projects` as well as `/api/departments`), and that neither listing departments nor a `project_unknown` error gives a session a private project or marks it.
- [x] T015a One test per row of the tables "What keeps project names private" and "No edit, but a test" in
  changes-to-other-specs.md.
- [x] T015b Event reads look up project names for the reader, for the operator, members and sessions.
  Tests: a Todo moved off a private board, and a board made private afterwards. A session on the
  private board reads the moved Todo, is not marked, and can still comment on it; so does a
  session that moved it by id without reading it first. (One that read it on the private board was
  marked then, correctly.) A person on the board still sees the old project, and a non-member sees no event.
  A scoped session sees no other department's project in any event, since `department-scope/redact.ts`
  hides only session and Todo ids.
- [x] T016 [P] Live frames for projects, sent only to those who may read the department
  (`calendar/privacy/feed.ts`).

**Checkpoint**: everything in quickstart.md's API section works with curl.

## Unit C: project boards and the Project filter (US2)

- [x] T020 A project in `board-route.ts`: key, link and the "not available" page (contracts/board-link.md). Tests for
  every row of its two tables and for today's links.
- [x] T021 A department's board queries by `rootDepartment` (R8a), and `BoardId`'s new kind goes through
  `use-board.ts`, scroll memory and the optimistic move. Correct the comments this makes false. The types do not catch
  a place that treats every board but a department's as Everything, so check each `kind === "department"` and
  `kind !== "department"` in `packages/web/src`. Known: "Archive Done Sessions…" (`board-page.tsx:116`), which is not
  registered on a project's board; the people the Person filter offers (`:484`) and a member's abilities
  (`use-board-member-view.ts:19`), which are the project's department's; and the member route (`member-routes.tsx:23`).
  A test for each, the first being that the command is absent.
- [x] T022 `hooks/use-projects.ts` and `lib/project-api.ts`.
- [x] T023 The title menu as a tree: projects under departments, search, counts and keyboard, as in mock-up
  `proj-picker`. Personal, Yours, archived, Attention, Everything and New board keep their places.
- [x] T024 The phone sheet (mock-up `m-proj-picker`).
- [x] T025 `project` as a filter field: groups by department, chip, phone sheet, link, memory, how it follows the
  Department filter, and both chips on a project's board (FR-024, FR-025; mock-up `proj-filter`). A test for each row
  of "Leaving a board by a chip" (contracts/board-link.md), with a project remembered from Everything. The note that part
  of the board is not available (FR-030). `docs/todo-board-filters.md`.
- [x] T026 [P] Project and department names on cards and list rows (FR-026).

## Unit D: filing and managing (US1)

- [x] T030 Project beside Department in the create form, starting from a project's board (FR-027).
- [x] T031 [P] Project row on the Todo page; on a sub-Todo it names the root and cannot be changed.
- [x] T032 [P] "Move to project" on the card and row menus.
- [x] T033 New project, rename, describe, archive with its count (mock-up `proj-new`).
- [x] T034 The department move says which project the Todo leaves and offers one of the destination's
  (FR-005).
- [x] T035 [P] `project_changed` in the activity feed; the project on sub-Todo board headers (FR-031).
- [x] T036 The same for members, by role. On a shared board they file from the Todo's page: a card cannot tell whether they may edit its whole tree.

## Unit E: agents (US4)

- [x] T040 Refs in the MCP tools' handling and the one description (contracts/mcp.md). The manifest
  budget test passes with its ceiling unchanged (SC-005).
- [x] T041 The project's name and description in the dispatch and delegation briefs.
- [x] T042 [P] The project in the board walk's view and the hook payload; `docs/board-hooks.md`.
- [x] T043 [P] The ref form in the `todo-handling` skill.

## Unit F: boards in tabs (US3)

- [ ] T050 `board:` tab ids, kind, icon and title; the tab's own filters; one tab per key (contracts/board-link.md).
- [ ] T051 "Open in its own tab" and "Copy link" on every board: "Copy link" is in the menu on a
  department's board, which keeps Share, and a button on every other board (FR-029).
- [ ] T052 Changing the board, or the Department or Project filter, inside such a tab. Reload and restore.

## Unit H: the calendar (US6)

- [x] T070 Repeats keep a project (FR-015): the template, the routes (contracts/http.md, Repeating Todos), the
  occurrences, and `op: "repeat"`. A repeat whose project is archived shows a problem, as one whose board cannot
  be read does. Tests: changing the title keeps the project; changing the board clears it; giving it a parent clears it;
  a parent moved between projects takes the next occurrence with it; a client that sends `projectId` is refused; a
  series' answer with its title changed can be sent back, and keeps its project.
- [x] T071 [P] The project beside the board on calendar rows and the Planned line (FR-032). Tests: a reader off the
  board gets neither; a preview of a repeat under a Todo names that Todo's project.
- [x] T072 The project in block details, the Agenda, the lists and accessible names, desktop and phone.
- [x] T073 [P] Board and project on each Todo of a run's context, and the line in the `calendar-scheduler` skill (FR-033).
  Tests: a Todo the person may not read is still only busy time; filing a Todo leaves the fingerprint as it was. Then one
  real run with a rule that names a project.
- [x] T074 [P] Project beside Board in the repeat's form, hidden when it has a parent. The changes list says a repeat's
  project by name.
- [x] T075 [P] `docs/calendar.md` and the `calendar` skill.

## Unit G: the whole

- [ ] T060 SC-004: a private project with a distinctive name, looked for by a non-member user, an
  open agent and a scoped one, on every route in the gateway's table and in frames, briefs, hook
  payloads, the board walk's view, calendar answers, other people's scheduler runs, and what a custom app can list. Repeat it after one of the project's Todos has moved to an open
  department, and for a board made private after its project was used.
- [ ] T061 SC-002 and the journeys of US1 to US6 in a sandbox instance, desktop and phone, with
  SC-001's clicks counted.
- [ ] T062 [P] SC-007's benchmark on 10,000 Todos.
- [ ] T063 [P] `docs/projects.md`: what a project is and is not (no privacy, roles or memory of its
  own), refs, links, and that a link shows its slugs.
- [ ] T064 An older build starts on the upgraded database, and the new build starts on it again.
- [ ] T065 Contrast and clipping checks on every new surface (FR-070).

## Requirements to tasks

| Requirements | Tasks |
|---|---|
| FR-001 to FR-004 | T002 to T007 |
| FR-005, FR-006 | T006, T011, T034 |
| FR-015 | T070, T074 |
| FR-007, FR-009 | T003, T010, T014, T033 |
| FR-008 | T005, T035 |
| FR-010 | T011, T014, T031, T036 |
| FR-011, FR-012 | T006, T008, T061 (no id changes; the sprint filter inside each scope) |
| FR-013, FR-014 | T041, T042 |
| FR-020 to FR-025 | T008, T011, T020 to T025, T061 |
| FR-026, FR-027 | T026, T030 |
| FR-028, FR-029 | T020, T025, T050 to T052 |
| FR-030 | T011, T015, T025 |
| FR-031 | T035, T061 |
| FR-032, FR-033 | T071 to T073 |
| FR-040 to FR-044 | T010, T011, T013 to T016, T060 |
| FR-045 | T063 (and the memory build's own store tests) |
| FR-050, FR-051 | T012, T040, T043 |
| FR-060, FR-061 | T002, T020, T064 |
| FR-070 | T065 |
