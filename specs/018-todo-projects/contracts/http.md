# Contract: HTTP

## Refs

`<ref>` is `<department>`, `<department>.<project slug>` or `<department>.-` (no project).

Reading a ref, in order:

1. An existing department with exactly that text: that department.
2. Otherwise, when the text before its last dot is an existing department: the project with that
   slug there, or no project for `-`. An unknown slug is an error and never makes a department.
3. Otherwise: a department's name, as today.

## Projects

| Route | Who | Answer |
|---|---|---|
| `GET /api/projects?department=<slug>&includeArchived=true` | Any caller, narrowed to departments they may read | `{ projects: [Project] }`, by department then name |
| `POST /api/departments/:slug/projects { name, description? }` | Operator | 201 `Project` |
| `PATCH /api/projects/:id { name?, description? }` | Operator | `Project` |
| `POST /api/projects/:id/archive { confirm? }` | Operator | `Project`; 409 `project_has_open_todos` with `openTodos` when there are some and `confirm` is not true |
| `POST /api/projects/:id/unarchive` | Operator | `Project` |

```json
{ "id": "prj_…", "ref": "platform.website", "department": "platform", "slug": "website",
  "name": "Website", "description": null, "archived": false, "archivedAt": null,
  "openTodos": 12, "todos": 40 }
```

The write routes join `control-plane-routes.ts:51`, so a session cannot call them. On a private
department they take its owner, as the privacy routes of spec 013 do.

`GET /api/departments` and `/api/departments/:slug` rows gain
`projects: [{ ref, name, description, openTodos }]`, without archived ones. A reader who may not
read a private department gets no `projects` key on its row. Neither does a session that may read
it: a listing nobody narrowed must not hand a session private content and mark it for life (spec
013 FR-073). The row says `projectsHidden: true` instead, and only to a session on that board.

A Todo list that names exactly one department, or projects of exactly one, carries that department's
`projects` beside the page. That is how a session reads a private board's projects: by naming it.

| Error | Status | `code` |
|---|---|---|
| Name missing or too long | 400 | `project_invalid_name` |
| Name taken in the department | 409 | `project_name_taken` |
| Unknown project, or one the caller may not read | 404 | (the plain `Not found`) |
| Archived project named for a Todo | 409 | `project_archived` |
| A department given to make a project in is archived | 409 | `department-archived` (today's) |

## Todos

- `POST /api/work-items`: `department` takes a ref. With `parentId`, a project ref is refused:
  400 `project_on_subtask`, naming the root.
- `PATCH /api/work-items/:id`: `department` takes a ref. A ref into the Todo's own department changes
  only the project, and needs only the rights of a label edit. `<department>` alone, for the
  department it is already in, changes nothing. To leave a project, send `<department>.-`.
- `POST /api/work-items/:id/department`: the same. A ref into the Todo's own department is open to
  whoever may edit the Todo. Any other is the operator's, as today. The answer gains
  `project: { from, to }`.
- A project ref that does not resolve: 400 `project_unknown`, with the department's projects in
  `projects`. On a private department a session gets no names, and is told to list the department
  first: marks are recorded on successful answers only, so an error must not carry private content.
  On a department the caller may not read, the answer is the one an
  unknown department gives.
- `GET /api/work-items` and `GET /api/search/work-items`: `department` takes a ref and may repeat, up
  to 20 times. Entries combine as OR. More than 20 is 400.
  - `department=platform` keeps its meaning: the Todo's own department.
  - A project ref matches through the root, so sub-Todos are included unless `rootsOnly`.
  - Entries that do not resolve, or that the caller may not read, match nothing and are counted
    together in `unavailable: <n>` on the page. The two cases are not told apart.

## Members

| Route | Who |
|---|---|
| `GET /api/member/projects` | Any member: projects of the departments they hold |
| `POST /api/member/boards/:department/projects`, `PATCH /api/member/projects/:id`, `POST /api/member/projects/:id/archive`, `…/unarchive` | A member with the owner role on it |
| `GET` and `POST /api/member/boards/:department/todos` | Today's roles. `department` takes refs into that department only; another department's is 404 |
| `PUT /api/member/todos/:id/project { project: <ref> }` | A member who may edit the Todo, within its department |

## Scoped sessions

`GET /api/projects` is listed in `gateway/department-scope/rules.ts` as kind `departments`: only the
session's own. The write routes are listed as refused. On Todo routes the gate holds refs to the
session's department: a ref into another one reads as unknown.

## Privacy (spec 013)

Reads go through the same visibility check as Todos. `GET /api/projects` without a `department` leaves
private ones out for a session. A successful answer that gives a session a project of a private
department is recorded as received private content, like a Todo of that department. The recorder finds
Todos and sessions by their ids today, so it learns `prj_` ids and refs.
