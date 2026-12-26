# Feature Specification: Projects inside departments, and boards at any scope

**Feature Branch**: `spec/todo-projects`

**Created**: 2026-12-15 | **Revised**: 2026-12-23, against `main` with the calendar on it

**Status**: Approved by the operator on 2026-12-24, with the three recommendations at the end accepted. Being built.

**Input**: Add projects as a level inside departments: a department holds projects, and a Todo
belongs to one project, or to none and sits directly in its department. Projects come in
addition to departments, not instead of them. A board shows exactly one of: one project;
several projects, or a whole department (all its projects plus its Todos in no project);
several departments, or everything.

## Problem

A department is the only grouping a Todo has that is also a place. Checked on `main` at 754e44d1e,
which has the calendar:

- A board is one department, everything, the Attention list, or one Todo's sub-Todos
  (`packages/web/src/routes/todos/board/board-route.ts:10`). A **Department** filter shows several
  departments together. Nothing sits between "all of Platform" and one Todo.
- Two pieces of work in one department share one board. The ways to separate them today are a
  label, which is not a place and has no page, or a new department, which brings an id prefix,
  its own members and, for some, its own agents.
- The calendar plans Todos and repeats from every board, and says whose board each is on. It cannot
  say which piece of work, and the scheduler is told neither.
- The calendar spec (`specs/013-todo-calendar/`) settled on "a board is a project; there is no
  separate project layer inside boards". The operator has since asked for that layer.

## Terms

- **Department**: unchanged. It owns the id prefix, the members and their roles, the private
  setting, and the scope (open, scoped or dedicated). Spec 013 calls it a *board*.
- **Project**: a named group of Todos inside one department. It organises work. It grants
  nothing and restricts nothing.
- **No project**: the Todos of a department that are in none of its projects.
- **Board**: a view of Todos in status columns: one project, one department, everything, the Attention
  list, or a Todo's sub-Todos. Its filters narrow it.
- **Ref**: the written form of a place: `platform` for a department, `platform:website` for a
  project in it, `platform:-` for its Todos in no project.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Group a department's Todos into projects (Priority: P1)

The operator makes a "Website" project in Platform and puts Todos in it. Each Todo keeps its
id. Its sub-Todos come with it. Everything else in Platform stays as it was.

**Why this priority**: every other story needs projects to exist.

**Independent Test**: on an instance with existing Todos, create a project, put two Todos with
sub-Todos in it and create a third there. Check the ids, the sub-Todos' project, and that every
other Todo reads as before.

**Acceptance Scenarios**:

1. **Given** a Todo `PLA-12` in Platform, **When** it is put in Website, **Then** it is still
   `PLA-12`, it and all its sub-Todos show Website, and its history says who moved it.
2. **Given** a sub-Todo, **When** someone tries to set its project, **Then** it is refused, and
   the answer names the top-level Todo to set it on.
3. **Given** a Todo in Website, **When** it moves to Growth, **Then** it leaves Website in the
   same step, and lands in the Growth project the request named, or in none.
4. **Given** departments that Todos follow on assignment, **When** a Todo in Website is assigned
   to an agent of Growth, **Then** it stays in Platform and in Website.
5. **Given** an archived project, **When** someone files a Todo in it, **Then** it is refused.
   The Todos already there keep working.

---

### User Story 2 - Open a board at the scope I want (Priority: P1)

From the board's title the operator opens one project, one department or everything. To see several
projects together they tick them in a **Project** filter, beside the **Department** filter that
already shows several departments. The board shows those Todos in the usual columns with true counts.

**Why this priority**: it is the operator's request in their own words.

**Independent Test**: two departments, two projects in each, and Todos in and out of projects.
Open one project, several projects, one department, several departments and everything, and compare
every column's Todos and count with the database.

**Acceptance Scenarios**:

1. **Given** Platform with projects Website and Billing and two Todos in no project, **When**
   the Platform board opens, **Then** all of them show, and each card in a project names it.
2. **Given** the title's menu, **When** Website is pressed, **Then** its board opens.
3. **Given** the Platform board, **When** Website and Billing are ticked in the Project filter,
   **Then** the board shows exactly their Todos.
4. **Given** Everything, **When** Website in Platform and Launch in Growth are ticked, **Then** the
   board shows exactly their Todos, and each card names its department and project.
5. **Given** those two ticked, **When** the Department filter is set to Platform, **Then** Launch is
   dropped from the Project filter, because the two together could only be empty.
6. **Given** a board of Website, **When** "New Todo" is used, **Then** the form starts in
   Platform and Website.
7. **Given** a phone, **When** the title is tapped, **Then** the same places open in a sheet
   with 44px rows, and Project is a row of the filter sheet. Nothing scrolls sideways.

---

### User Story 3 - Keep and share a board (Priority: P2)

The operator keeps "Website + Billing" as a tab of its own beside their chats and sends the link
to a colleague.

**Why this priority**: picking a scope again every day would make several-project boards a
novelty. It needs stories 1 and 2.

**Independent Test**: open a several-project board in its own tab, reload, and open its link in
another browser as the operator and as a second owner account.

**Acceptance Scenarios**:

1. **Given** any board, with or without projects or departments ticked, **When** "Open in its own
   tab" is used, **Then** it opens as a tab named after what it shows. The tab survives a reload with
   its filters.
2. **Given** that board is already open in a tab, **When** it is opened again, **Then** the
   existing tab comes to the front.
3. **Given** a board's link, **When** another owner of the instance opens it, **Then** they
   see the parts they may read. A part they may not read and a part that does not exist give the
   same message.
4. **Given** a project is renamed, **When** an old link to it is opened, **Then** it still works.

---

### User Story 4 - Agents work within projects (Priority: P2)

The operator tells an agent "file these under Website". The agent does it with the tools
it has. A session started on a Todo is told which project the Todo is in and what it is for.

**Why this priority**: agents create most Todos. If they cannot use projects, projects stay
empty.

**Independent Test**: from an agent's session, list departments, create a Todo in a project,
list that project's Todos and move an existing Todo into it. Then dispatch it and read the brief.

**Acceptance Scenarios**:

1. **Given** a session, **When** it lists departments, **Then** each shows its projects by name
   and ref.
2. **Given** a ref with no such project, **When** a session creates a Todo there, **Then** it is
   refused, the answer lists the department's projects, and no department or project is made.
3. **Given** a Todo in Website is dispatched, **When** the session starts, **Then** its brief
   names Website and gives its description.
4. **Given** a scoped agent of Growth, **When** it lists or names anything in Platform's
   projects, **Then** it learns nothing: the answer is that of an unknown department.

---

### User Story 5 - Projects on personal and private boards (Priority: P2)

On their personal board the operator keeps "House move" and "Tax" as projects. Nobody else sees
either, not even their names. To plan the move with a partner, they make a private board and
invite them.

**Why this priority**: the operator asked for both personal grouping and privacy. This is where
the two specs meet.

**Independent Test**: put a project with a distinctive name on a private board. As a non-member
user and a non-member agent, look for the name in every list, search, feed, hook payload,
brief and error message.

**Acceptance Scenarios**:

1. **Given** a project on a personal board, **When** its Todos are dispatched by any route,
   **Then** only that person's own agents can be started, as for any Todo on that board.
2. **Given** a project on a private board, **When** a non-member looks anywhere, **Then** its
   name, description and existence do not appear.
3. **Given** an agent on a private board, **When** its session lists departments, **Then** that
   board's projects are left out and the session is not marked. **When** it then lists that board
   by name, **Then** it gets the projects and is marked, as for any of the board's Todos.
   A person's own agent is given the projects of that person's personal board without asking, as it
   is given the Todos.
4. **Given** a Todo in a project on a private board, **When** it moves to a department other
   people read, **Then** spec 013's owner and confirmation rules apply unchanged.

---

### User Story 6 - Projects on the calendar (Priority: P2)

The calendar says a block is for "Platform · Website", and not only for Platform. The operator writes
"Website work before 11:00" in their calendar's rules, and the scheduler can follow it. A weekly
"Update the plugins" repeat makes its Todos in Website.

**Why this priority**: the calendar is where work from every board meets, so it is where one board's
name says least. It needs story 1.

**Independent Test**: on a turned-on calendar, plan Todos of two projects and one in none. Read the
calendar, its lists and a scheduler run's context. Make a repeat in a project and one under a Todo.

**Acceptance Scenarios**:

1. **Given** a planned Todo in Website, **When** its block is opened, **Then** it says Platform and
   Website. Its colour is Platform's.
2. **Given** a rule that names Website, **When** the scheduler runs, **Then** its context says which
   Todos are in Website.
3. **Given** a repeat in Website, **When** its next Todo is made, **Then** it is in Website.
4. **Given** a repeat that makes its Todos under a Todo in Website, **When** that Todo moves to
   Billing, **Then** the repeat's next Todo is in Billing.
5. **Given** a calendar read by somebody who is not on a private board, **When** a block is for one of
   its Todos, **Then** they see busy time, with no board and no project.

### Edge Cases

- **A Todo becomes a sub-Todo**: it takes its new root's project, or none. Its history says so.
- **A sub-Todo is detached**: the new top-level Todo keeps the project it was following when the
  project is in its own department, else it has none.
- **A sub-Todo whose own department differs from its root's**: allowed today between open
  departments. It is in its root's project.
- **Two projects with the same name**: refused within a department, ignoring case. Allowed in
  different departments; wherever both show, the department's name is shown too.
- **A department already registered with a colon in its name**: it keeps working, and wins over
  reading the text as department and project. No new one can be made.
- **A repeating Todo's project is archived, or the series moves to another board**: later
  occurrences land in no project, and the series says why.
- **A ticked project is archived**: it still shows. Links to finished work keep working.
- **A ticked project no longer resolves**: the rest shows, with a note that part of the board is not
  available. When none of them resolves, the board is empty and says so. It never shows everything.
- **A Project filter remembered from another board**: a department's board applies the part of it that
  is in that department, and ignores the rest, as it ignores a remembered Department filter.
- **"Archive Done Sessions…" on a project's board**: not offered, as on a sub-Todo board. It covers a whole
  department, or everything, whatever the filters say, so on a project's board it would reach too far.
- **An older build is run and then upgraded again**: it ignores projects and may move Todos
  between departments. The next boot drops memberships that no longer fit, logs the count, and
  starts.
- **A department is archived**: its projects go with it, and come back with it.
- **The Department filter with "Show sub-Todos"**: it goes by each Todo's own department, as today, and
  a department's board by the root's. They differ only for a sub-Todo in another department than its
  root.

## Requirements *(mandatory)*

### Functional Requirements

**Projects**

- **FR-001**: A project MUST belong to exactly one department, and have a name (1 to 80
  characters, unique in its department ignoring case), an optional description, and a short
  fixed slug made from its first name. Renaming MUST NOT change the slug.
- **FR-002**: A top-level Todo MUST be in one project of its own department, or in none. A
  sub-Todo MUST always be in its root's project and MUST NOT hold one of its own.
- **FR-003**: A Todo in no department MUST NOT be in a project.
- **FR-004**: A Todo's project and its root's department MUST never disagree. Every write that
  changes a root's department or parent MUST settle the project in the same transaction: an
  edit, a department move, an assignment, a reparent or detach, and a create.
- **FR-005**: Moving a Todo to another department MUST take it out of its project, and MAY put
  it in a named project of the destination in the same request. The screen that moves it MUST
  say which project it leaves.
- **FR-006**: Assigning a top-level Todo that is in a project MUST NOT change its department. A
  sub-Todo's own department may follow its assignee as today. Its project is still its root's.
- **FR-007**: Archiving a project MUST stop new Todos entering it and take it out of pickers,
  and MUST change nothing else. It can be undone. An archive with open Todos MUST ask first and
  give the count. Projects are not deleted in this version.
- **FR-008**: Every change of project MUST be recorded on the Todo with who did it, from which
  project, to which, and why when it was a side effect of another change.
- **FR-009**: The operator, and a person with the owner role on the department, MUST be able to
  create, rename, describe, archive and un-archive its projects. Agents MUST NOT, in this
  version.
- **FR-010**: Whoever may change a Todo's labels or sprint MUST be able to set its project within
  its department, and nobody else: the operator, the Todo's creator and its assignee, and a member
  in the trees they may edit. Whoever may create a Todo MAY file it in a project.
- **FR-015**: A repeating Todo (spec 013) MUST be able to have a project of its board, and each
  occurrence MUST be created in it while it is open and in that department. A repeat that makes its
  Todos under a Todo MUST NOT have one of its own: they follow that Todo's root, as any sub-Todo does.

**Ids, sprints and dispatch**

- **FR-011**: Todo ids MUST keep the department's prefix. A project has no prefix, and changing
  project MUST never change an id.
- **FR-012**: Sprints MUST stay company-wide and independent of projects. The sprint filter MUST
  apply inside any scope.
- **FR-013**: Dispatch, auto-start and the board walk MUST decide what may start exactly as
  today. A project neither allows nor prevents a start. The board walk's view of a Todo MUST
  name its project, so the operator's own rules can refer to it.
- **FR-014**: The brief of a session started on a Todo, by dispatch or delegation, MUST give the project's
  name and description, when there is one. One woken by a mention or an answered decision reads it from the Todo. Board hooks MUST carry the project in their payload.
  A session given a private department's project in its brief MUST be marked with that board (spec 013 FR-078), so
  that it stays the board's after the Todo has left it. What a session was told while the department was open is not
  marked, here as anywhere. Made private later, the department MUST keep the chats of the Todos then in it: the link
  holds them, and when a Todo leaves a private department that has projects, archived ones included, by a move or a new
  parent, its chats are marked first, whether or not it was in one. A chat whose Todo had already moved away stays open.

**Boards**

- **FR-020**: It MUST be possible to show each of: one project; several projects; one department;
  several departments; everything. One project, one department and everything are boards. Several
  projects, which may come from different departments, and several departments are filters on them.
- **FR-021**: A department's board MUST show the Todos of all its projects and those in none. A
  Todo is on the board of its root's department and project, whatever its own department says. So
  a sub-Todo shown by "Show sub-Todos" is always on the same boards as its root.
- **FR-022**: Each column and header MUST give the true count for what is shown, and page as today.
- **FR-023**: The board's title menu MUST list each department's projects beneath it. Pressing a row
  opens that board. The department being shown starts unfolded and the rest folded; the reader can
  change that while the menu is open, and can type to find a board or project.
- **FR-024**: **Project** MUST be a filter like the others (several values, is / is not, search,
  counted on the server, kept in the link and in the browser), beside Department. Its values are
  grouped by department, each with "No project" last. On a department's board, and when departments
  are ticked, it MUST offer only theirs; ticking departments MUST drop projects outside them.
- **FR-025**: On a project's board the Department and Project chips MUST read what the board is.
  Another choice of project opens the department's board with it, and another choice of department opens
  Everything with it, as the Department chip does on a department's board today. Choosing departments from a
  project's board MUST clear the Project filter, and from a department's board MUST drop any remembered project
  that board was not applying.
- **FR-026**: Cards and list rows MUST name their project wherever the board is wider than one
  project, and their department wherever it spans several, in text and not by colour alone. A Todo in no
  project shows no project line.
- **FR-027**: "New Todo" on a project's board MUST start in that project. Filters do not set where it
  starts, as today.
- **FR-028**: What a board shows MUST be in its link. Links that work today MUST keep working and mean
  the same.
- **FR-029**: Any board MUST be openable in a tab of its own, one tab for each combination of board,
  departments and projects, named after them. It keeps its filters and survives a reload. The Todos tab
  keeps working as today. Every board MUST offer "Copy link". "Share" gives a role on a department, so
  it MUST stay on a department's board.
- **FR-030**: A project the reader may not read MUST be indistinguishable from one that does not exist,
  in the answer, its counts and its message.
- **FR-031**: Attention and sub-Todo boards MUST behave as today. A sub-Todo board's header MUST name the
  root's project, and it has no Project filter, since its Todos share one.

**The calendar (spec 013)**

- **FR-032**: Wherever the calendar names a Todo's or a repeat's board in words, it MUST name the
  project too: block details, the Agenda, the lists, and what a screen reader is told. Colour MUST stay
  the board's. A reader who is not told the board MUST NOT be told the project.
- **FR-033**: A scheduler run MUST be told the board and the project, by name, of each Todo it plans and
  its person may read, so that the person's own rules can speak of them. The built-in placing rules MUST
  NOT depend on a project, and a change of project alone MUST NOT start a run.

**Who may see and do what**

- **FR-040**: Roles MUST stay on departments. A role on a department covers all its projects. A
  project has no members of its own in this version.
- **FR-041**: Confinement of agents MUST stay on departments (spec 005, D1). A scoped or
  dedicated department may have projects, seen and used only by those who may see the
  department. An agent MUST NOT be confined to one project in this version.
- **FR-042**: The private setting MUST stay on departments. A project is private when its
  department is. A project's name, description and existence are private content in the sense of
  spec 013 FR-073 and FR-077.
- **FR-043**: A personal board MUST be able to hold projects. FR-070, FR-075 and FR-083 to FR-085 of
  spec 013 apply to their Todos as to the board's others.
- **FR-044**: Every rule above MUST be enforced by the gateway, for the web, the HTTP API, member
  routes, scoped sessions and MCP tools. Hiding a control is not enforcement.
- **FR-045**: Memory stores MUST stay one per department (spec 017). A project does not change
  which store a session uses.

**Agents**

- **FR-050**: Through the existing tools an agent MUST be able to list a department's
  projects (a private department's only by naming it, per spec 013 FR-073, except that a person's own
  agent has their personal board's), create a Todo in one, list and search one, and move a Todo between
  projects of its department. Every tool result that names a Todo's department MUST name its project too.
- **FR-051**: This MUST add no tokens to the tool manifest, which is at its ceiling.

**Existing data**

- **FR-060**: Every existing Todo MUST start in no project, and nothing existing is rewritten.
  With no projects, every screen, link, tool and API answer MUST read as today, with seven
  exceptions: the way to make a project; Copy link and a tab of its own on every board (FR-028, FR-029); `project`,
  empty, on a Todo's answer; `projects`, empty, on a department's row and on a list that names one department; a scheduler run is told each Todo's board (FR-033); a sub-Todo in another
  department than its root, which "Show sub-Todos" now shows on its root's board (FR-021); and
  text with a colon, which can no longer make a new department.
- **FR-061**: An older build MUST start on a database that has projects and ignore them.

**Look**

- **FR-070**: New surfaces MUST use the Hero tokens and shared primitives, with no raw colours,
  show state in text as well as colour, and have zero AA contrast failures and no clipping at
  1440×900 and 390×844, light and dark. The mock-ups are in
  `docs/design/hero-theme/mockups/site/hero-plus/` (`proj-*` and `m-proj-*`).

### Key Entities

- **Project**: an id, its department, a slug, a name, a description, whether it is archived and
  since when, who made it and when.
- **Project membership**: a top-level Todo and the one project it is in.

## Success Criteria *(mandatory)*

- **SC-001**: From any board, opening one project takes at most three clicks. On Everything, showing
  two projects together takes three on a desktop and four on a phone, whose filters are in a sheet.
- **SC-002**: In a test over two departments, four projects and each of FR-020's five, each column's
  Todos and count equal what the database holds.
- **SC-003**: In a test that applies every write which can change a Todo's department or parent,
  no Todo is ever in a project of another department.
- **SC-004**: A distinctive project name on a private board is found nowhere by a non-member user
  or agent: lists, search, feeds, briefs, hook payloads, board-walk view, live frames,
  calendar answers and scheduler runs of other people, errors.
- **SC-005**: The tool manifest token counts are equal to or below those before the change.
- **SC-006**: On a database with no projects, the existing web and gateway tests for boards pass
  unchanged, apart from those that pin what this spec changes: a department board's query, which now goes by
  the root (FR-021); Copy link on every board (FR-029); `project` on every Todo answer, and the page reading
  projects; a ref where a member's create names a board; the new routes; and the pinned hashes of the tool
  manifest, whose size SC-005 holds.
- **SC-007**: A several-project column over 10,000 Todos answers within 1.5 times the time of a
  department column on the same data.

## What changes in other specs

The full list is in [changes-to-other-specs.md](changes-to-other-specs.md). In short:

- **Spec 013 (calendar)**: its rules and tables do not change, only some wording, which this pull
  request edits. "A board is a project" is withdrawn. "House move" becomes a project on the personal
  board, or a private board when it is shared. The build extends some of its modules, for FR-015,
  FR-032 and FR-033 and so that nothing leaks.
- **Spec 017 (memory)**: nothing. It already leaves per-project stores out.
- **Spec 005 (department scoping)**: no rule changes. "Departments, not a new project concept" was
  about confining agents, and stands. Its gate learns refs.

## Questions, answered

The operator approved the plan on 2026-12-24 as recommended here, so each recommendation is the answer.

1. **Is the private setting on departments enough?** Recommended: yes. A private project inside a
   shared department would be a second privacy boundary through every check that now asks about a
   department, and a check that missed it would show private Todos to colleagues. Work that fewer people may see goes on a private board.
   (FR-042, research R3)
2. **Should projects have their own members, or confine an agent?** Recommended: not in the
   first version. A role on the department covers its projects. (FR-040, FR-041)
3. **May agents create projects?** Recommended: not yet. They can use the ones you make. A
   later version can allow it in a chat where you asked for it. (FR-009)

## Assumptions

- **A1.** Departments number in the tens and projects in the low hundreds.
- **A2.** A Todo in two projects at once is not needed. Labels cover cross-cutting groups.
- **A3.** "Several projects" may come from different departments, for example Website in Platform
  with Launch in Growth. The request does not limit it. (FR-020)
- **A4.** A slug in a link is acceptable to show to whoever is given the link, as a department's
  slug is today.

## Out of scope (first version)

- Members, roles or a private setting per project; confining an agent to a project.
- A prefix, sprint, budget or memory store per project.
- Moving a whole project to another department; deleting or merging projects.
- Boards saved by name on the gateway. A tab or a link keeps a board.
- A page per project with files, notes or a timeline; project status and dates.
- Changing a Todo's project from the remote MCP connector. It can file a new Todo in one and list
  one; its route list has no department move today, and this version does not add it.
- Work hours, colours or scheduler settings per project on the calendar. A Todo or a repeat can have its
  own work hours already.
- A project for Todos made from Google events (spec 013 FR-064). They land in their department and
  can be filed from there.
- Agents creating projects; a hook or auto-start rule that matches on project.
- A board over several departments for a member (a person who is not an owner of the instance).
  Members get a project's board and the department's. They have no filters today.
- Selecting many Todos at once on a board. An agent can move many for you.
