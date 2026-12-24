# Contract: HTTP

## Refs

`<ref>` is `<department>`, `<department>:<project slug>` or `<department>:-` (no project). A department
slug cannot hold a colon by the gateway's own pattern (`gateway/departments-api.ts`, `SLUG`), so the
two parts cannot be confused. The one exception is an open instance where somebody once typed such
a name. *Existing department* below means a row in `departments`.

**Reading**, in this order:

1. The whole text is an existing department: that department.
2. The text has no colon: a department's name, as today. On an open instance a new one is made.
3. The text has a colon: split at the last one. The left part must be an existing department that the
   caller may read, and the right part a project in it or `-`. Anything else is refused with
   `project_unknown`, and makes nothing.

**No shadowing.** Making a project is refused when its ref is an existing department's name; the slug
takes the next free suffix instead. In the other direction, no new department may have a colon in its
name. What that means depends on who asks, because registering one must never stop a boot or a listing:

| Where a name with a colon turns up | What happens |
|---|---|
| A request names it for a Todo | Read as a ref (step 3), never made |
| Boot repair finds Todos already in it (`reconcileDepartmentRegistry`) | Registered, as today. It is old data, and the boot must succeed |
| An org file, the config or a board role names it, and a listing would register it | Skipped and logged. The rest is listed |
| A Todo is assigned to an agent whose department it is | The Todo stays in its department |
| Work is delegated to that agent with a new Todo | The Todo is made in no department, as for an archived one |
| A custom app names it for a new Todo (`apps/host/todos.ts`) | Refused as a department that is not found. Apps take no refs in this version, and the rows they list carry no project |

If an older build ran in between and made such a department, it wins over a project with the same ref,
and boot logs the clash.

**One place splits refs.** `gateway/project-ref-request.ts` runs before every gate (private boards, department
scope, and the router of a board member's agent) on the routes that take a ref. It turns the value into a
plain department and a separate project, and everything after it sees only those. No later check parses a
ref. For a list, a project ref becomes `rootDepartment` and the project, so sub-Todos in other departments
stay in. A `project` key in a request body is refused as an unsupported field.

## Projects

| Route | Who | Answer |
|---|---|---|
| `GET /api/projects?department=<slug>&includeArchived=true` | Any caller, narrowed to departments they may read | `{ projects: [Project] }`, by department then name |
| `POST /api/departments/:slug/projects { name, description? }` | Operator | 201 `Project` |
| `PATCH /api/projects/:id { name?, description? }` | Operator | `Project` |
| `POST /api/projects/:id/archive { confirm? }` | Operator | `Project`; 409 `project_has_open_todos` with `openTodos` when there are some and `confirm` is not true |
| `POST /api/projects/:id/unarchive` | Operator | `Project` |

```json
{ "id": "prj_…", "ref": "platform:website", "department": "platform", "slug": "website",
  "name": "Website", "description": null, "archived": false, "archivedAt": null,
  "openTodos": 12, "todos": 40 }
```

The write routes join `control-plane-routes.ts:54`, so a session cannot call them. On a private
department they take its owner, as the privacy routes of spec 013 do. On a personal board that is its person alone.

`GET /api/departments` and `/api/departments/:slug` rows gain
`projects: [{ ref, name, description, openTodos }]`, without archived ones. A reader who may not
read a private department gets no `projects` key on its row. Neither does a session that may read
it: a listing nobody narrowed must not hand a session private content and mark it for life (spec
013 FR-073). The row says `projectsHidden: true` instead, and only to a session on that board. The one
exception is a person's own agent and that person's personal board, whose projects it gets: its sessions
carry that board's mark from the start, and its plain lists show the board's Todos already
(`Visibility.hiddenBoards`, which decides both).

`GET /api/departments/:slug` names its department: a session on that private board gets `projects` there, and
is marked. A department's `PATCH`, archive and unarchive answers carry `projects` the same way.

A Todo list that names exactly one department, or projects of exactly one, carries that department's
`projects` beside the page. That is how a session reads a private board's projects: by naming it.

| Error | Status | `code` |
|---|---|---|
| Name missing, too long or on more than one line | 400 | `project_invalid_name` |
| Description too long | 400 | `project_invalid_description` |
| Name taken in the department | 409 | `project_name_taken` |
| Unknown project, or one the caller may not read | 404 | (the plain `Not found`) |
| A project write on a private department by someone who may read it and does not own it | 403 | `not_board_owner` |
| Archived project named for a Todo | 409 | `project_archived` |
| A department given to make a project in is archived | 409 | `department-archived` (today's) |

## Todos

- `POST /api/work-items`: `department` takes a ref. With `parentId`, a project ref is refused:
  400 `project_on_subtask`, naming the root.
- `PATCH /api/work-items/:id`: `department` takes a ref. A ref into the Todo's own department changes
  only the project, and needs the rights to change labels (`mayRetagTodo`,
  `gateway/work-item-standing.ts`). `<department>` alone, for the
  department it is already in, changes nothing. To leave a project, send `<department>:-`.
- `POST /api/work-items/:id/department`: the same. A ref into the Todo's own department is also open
  to whoever may change its labels. Any other is the operator's, as today. The answer gains
  `project: { from, to }`.
- A project ref that does not resolve: 400 `project_unknown`, always with the same text: "No project
  <ref>. List the department to see its projects". It is the same for an unknown project, an unknown
  department and a department the caller may not read. Only on a department that is not private and
  that the caller may read does the answer also carry `projects`. It never carries a private
  department's: marks are recorded on successful answers only.
- The answer's `project: { from, to }` hides what data-model.md, Events, hides.
- A Todo's `project` sits on each row of a list and each node of a tree, and at top level on the `full` and `ids`
  views of one Todo. Create, edit, status and assign answers carry it as `workItem.project`.
- `GET /api/work-items` and `GET /api/search/work-items`:
  - `department` takes one ref. A plain department keeps its meaning, the Todo's own department. A
    project ref matches through the root, so sub-Todos are included unless `rootsOnly`. A ref with a colon that
    does not resolve, or that the caller may not read, is refused with the same `project_unknown` as above: an
    agent that mistypes one must not read the empty page as "no Todos".
  - `is.project` and `not.project` join the list's other multi-value filters
    (`work-items/list-match-filters.ts`): refs, repeated for several, at most 50, matched through the
    root. `platform:-` is Platform's Todos in no project.
  - In `is.project` and `not.project` only, a ref that does not resolve, or that the caller may not read,
    matches nothing: a kept link must still show the rest. They are counted together in `unavailable: <n>` on
    the page, and the two cases are not told apart. An `is.project` whose refs all fail returns no Todos.
  - A bare department in `is.project` or `not.project` is not a project ref, and counts in `unavailable`.
  - The page carries `unavailable` only when it is above zero. Its `projects` may be `[]`.
  - `rootDepartment`, which exists, is what a department's board on the web now sends (FR-021).
  - For spec 013, a ref in `department` or `is.project` names its board. One in `not.project` does not.

## Repeating Todos (spec 013)

Until the calendar work lands (tasks.md, Unit H), the series and Google routes do not split refs.

The series routes take the project as a ref in `board`, split like every other ref, so their own check of
`board` sees a plain department. The project must be open, in that board, and readable by the caller;
otherwise the answers are the ones above (`project_archived`, `project_unknown`). It is stored as
`projectId` in the series' `template`, whose reader refuses fields it does not list, so a client cannot send
one; an edit that sends a new `template` keeps it. A series' answer leaves `projectId` out of its `template`
(`calendar/series.ts`, `seriesView`, returns the whole template today), because `project` beside it already says it.
So a client can read a series, change the title and send the `template` back. As for a Todo, the series' own board without a project
leaves the project as it is, `<department>:-` clears it, and another board clears it.

A series with a `parentId` holds no project: its Todos follow the parent's root. Giving it a parent clears
`projectId`, and a project ref sent beside a parent is refused with `project_on_subtask`, naming the root.
Taking it off its parent leaves it in no project. A series' answer carries `project` like a Todo's, the root's when it
has a parent.

## The calendar (spec 013)

- `GET /api/calendar` gives each row that carries `board` a `project` beside it, `{ ref, name }`, when there is
  one. It is added where the board is (`calendar/board-hues.ts`, `withBoards`), after the reply has been
  narrowed to its reader, so a row that names no board names no project. The Planned line's `board`
  (`calendar/schedule-reply.ts`) gains the same.
- A scheduler run's context (`calendar/runs/context.ts`) gives each of its `todos` `board` and `project`, by
  name. It lists only Todos the calendar's person may read, and the run's session is that person's alone.
  Neither is in the plan's fingerprint, so filing a Todo starts no run.
- A change to a series that moved it between projects names both in the changes list, by the rule in
  data-model.md, Events.

## Members

| Route | Who |
|---|---|
| `GET /api/member/projects` | Any member: projects of the departments they hold |
| `POST /api/member/boards/:department/projects`, `PATCH /api/member/projects/:id`, `POST /api/member/projects/:id/archive`, `…/unarchive` | A member with the owner role on it |
| `GET` and `POST /api/member/boards/:department/todos` | Today's roles. The list takes `is.project` refs of that department. A create takes one ref in `department`. A ref into another department, its plain name included, is 404. The split is at the last colon |
| `PUT /api/member/todos/:id/project { project: <ref> }` | A member who may edit the Todo, within its department |

A member's own agent (a held session) has the tools and routes `mcp/held-chat-tools.ts` lists. It files a new Todo by
ref, and lists by one, on the boards its person holds. It has no department move, so it does not refile a
Todo, and it makes no project.

## Scoped sessions

`GET /api/projects` is listed in `gateway/department-scope/rules.ts` as kind `departments`: only the
session's own. The write routes are listed as refused. A create is put in the session's department
whatever it names, as today (`department-scope/gate.ts:123`), and keeps its project when the ref is into
that department. A project ref into any other is refused as unknown, so a project is never dropped
in silence.

## Privacy (spec 013)

Reads go through the same visibility check as Todos. `GET /api/projects` without a `department` leaves
out, for a session, the private departments that `Visibility.hiddenBoards` hides from it: all of them, except that a
person's own agent gets the projects of that person's personal board, as in `GET /api/departments`. A successful answer that gives a session a project of a private
department is recorded as received private content, like a Todo of that department. The recorder finds
Todos and sessions by their ids and repeating Todos by their board today, so it learns `prj_` ids. The mark
decides who may read that session from then on. It no longer holds back what the session writes, so no
write needs a new rule.
