# Data model: projects

Two new tables in the registry database. No existing table changes shape. Both are registered the
way the sprint tables are: created when missing and checked at boot
(`packages/hundredfold/src/work-items/migrate.ts:517`, `:580`, `:812`).

```sql
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'prj_[0-9a-f]*' AND length(id) = 16),
  department  TEXT NOT NULL REFERENCES departments(slug),
  slug        TEXT NOT NULL CHECK (slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) <= 40),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  name_key    TEXT NOT NULL,          -- the name, trimmed, NFKC-normalised and lower-cased by the gateway
  description TEXT CHECK (description IS NULL OR length(description) <= 2000),
  created_by  TEXT NOT NULL,          -- '@operator' or 'user:<id>'
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  archived_at TEXT,
  UNIQUE (department, slug),
  UNIQUE (department, name_key)
);

CREATE TABLE IF NOT EXISTS work_item_projects (
  work_item_id TEXT PRIMARY KEY REFERENCES work_items(id),
  project_id   TEXT NOT NULL REFERENCES projects(id),
  added_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wi_projects_project ON work_item_projects(project_id);
```

`department` never changes. `name_key` exists because SQLite's `NOCASE` folds ASCII letters only, so
"Été" and "été" would both be accepted. `slug` is made once from the first name: lower-cased, runs of
other characters become one hyphen, cut to 34 characters, hyphens trimmed from both ends, `project`
when nothing is left, then `-2`, `-3` and so on while it is taken or its ref is an existing
department's name. "!Urgent" gives `urgent`. An archived project keeps its name and slug, so neither can be reused.

## The rule

For every row in `work_item_projects`: the Todo is a root, and its `department` equals its
project's. One module, `work-items/project-membership.ts`, writes the table. It is called inside
the transaction of each write that can break the rule:

| Write | Where | What happens to the project |
|---|---|---|
| Create a root | `work-items/store.ts:383` | The named project, checked against the department and for archive |
| Create a sub-Todo | same | Naming a project is refused, with the root's id |
| Edit `department` | `work-items/store.ts:889`, and `updateWorkItem` at `:999`, which can write it though nothing on `main` does: it calls the module too | The named project of the new department, else none. Reason `department_moved` |
| Department move, sub-Todos included | `gateway/work-item-department-move-api.ts:185` (uses the edit above) | As above, for the root |
| Assign | `work-items/assignment.ts:98` | Unchanged: a root in a project keeps its department |
| Assign a sub-Todo | same | Its own department may change as today. Its project is its root's |
| Make a sub-Todo | `work-items/reparent.ts:317` | Own row dropped. Reason `reparented` |
| Detach to a root | same | The old root's project when the departments match, else none. Reason `reparented` |
| Reparent under another root | same | No row to write. It reads its new root's |
| Set the project | new | Within the department. Archived projects refused |
| An occurrence of a repeating Todo | `calendar/series.ts`, `createOccurrence` | The series' project when it is open and in the board's department, else none. Reason `series_project_unavailable` |
| An occurrence made under a Todo | same | No row to write: it is a sub-Todo |

Writing a project the Todo already has changes nothing and records nothing.

**Retries.** The project joins the fingerprints of a create (`work-items/create-idempotency.ts`) and an
edit (`work-items/update-fields.ts`), appended last and only when named, so older receipts keep
theirs. A retry with the same key and another project is then a conflict and not a false success.

**Repeating Todos.** A series keeps the project's id in its `template`, which is JSON, so 013's table
does not change. Changing the series' board clears it, and so does giving it a parent Todo
(`calendar_series_parents`): its Todos then read their root's. A series' change rows keep the template, and with it
the id, never a name.

## Boot

`projectRowsAreSound` refuses only what cannot be repaired: a membership with no such project or no
such Todo. Before it runs, `reconcileProjectMemberships` drops rows that break the rule (an older
build may have moved a Todo) and logs how many. Reads join on both `root_id` and the matching
department, so a stale row written while two builds share a database is never shown.

## Events

`project_changed` joins the kinds in `work-items/event-log.ts:30`, with detail
`{ project, from, reason?, origin? }`. `project` and `from` hold a **project id only**, or null. `reason`
is `department_moved`, `reparented` or `series_project_unavailable`, and is absent when a person or
session set it. It bumps the Todo's version, so boards refetch as they do for a sprint change.

A Todo takes its history with it when it moves, off a private board too, and a board can be made
private later. So a name is never stored in an event. Each reader of events looks it up and gives
`{ id, ref, name }`, or null when the reader may not be told. An event left with null on both sides is
dropped, so nothing says there was a project. Who may be told:

- **A person**: whoever may read the project's department now.
- **A session**: the same, and for a private department only while the Todo is on that board. A
  session that reads an ordinary Todo which once left a private board must not be handed the old
  project, because that would mark it for life and close its chat to everyone not on that board.
  The `project: { from, to }` of a move's answer follows the same rule, after the move.
- **A scoped session**: only its own department's projects.

The member serialiser lists the kind (`accounts/member-serialise.ts`, `MEMBER_DETAIL_KEYS`).

A project's own changes emit `company:changed` with `{ entity: "project", action, id, department }`
and no name. Its department decides who receives the frame: the privacy filter for frames
(`calendar/privacy/feed.ts`, 013) knows `todo` and `sprint` frames only, and would send this one to every
operator socket until it is taught.

## Read shapes

Compact and full Todo payloads, and the calendar's rows, gain one key, always the root's project:

```json
"project": { "id": "prj_…", "ref": "platform:website", "name": "Website", "archived": false }
```

`null` when there is none.

On the calendar it is `{ ref, name }` alone.

## Boards and filters (web only)

```ts
type BoardId =
  | { kind: "attention" }
  | { kind: "everything" }
  | { kind: "department"; slug: string }                         // unchanged
  | { kind: "project"; ref: string }                             // "platform:website"
  | { kind: "subtree"; rootId: string; depth: SubBoardDepth }    // unchanged
```

`project` joins `FILTER_FIELDS` (`packages/web/src/lib/todo-filter-params.ts`), with refs as its values.
