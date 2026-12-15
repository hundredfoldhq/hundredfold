# Data model: projects

Two new tables in the registry database. No existing table changes shape. Both are registered the
way the sprint tables are: created when missing and checked at boot
(`packages/hundredfold/src/work-items/migrate.ts:507`, `:556`, `:771`).

```sql
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'prj_[0-9a-f]*' AND length(id) = 16),
  department  TEXT NOT NULL REFERENCES departments(slug),
  slug        TEXT NOT NULL CHECK (slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) <= 40),
  name        TEXT NOT NULL COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT CHECK (description IS NULL OR length(description) <= 2000),
  created_by  TEXT NOT NULL,          -- '@operator' or 'user:<id>'
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  archived_at TEXT,
  UNIQUE (department, slug),
  UNIQUE (department, name)
);

CREATE TABLE IF NOT EXISTS work_item_projects (
  work_item_id TEXT PRIMARY KEY REFERENCES work_items(id),
  project_id   TEXT NOT NULL REFERENCES projects(id),
  added_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wi_projects_project ON work_item_projects(project_id);
```

`department` never changes. `slug` is made once from the first name: lowercased, runs of other
characters become one hyphen, cut to 40 characters, `-2`, `-3` and so on when taken, and `project`
when nothing is left. An archived project keeps its name and slug, so neither can be reused.

## The rule

For every row in `work_item_projects`: the Todo is a root, and its `department` equals its
project's. One module, `work-items/project-membership.ts`, writes the table. It is called inside
the transaction of each write that can break the rule:

| Write | Where | What happens to the project |
|---|---|---|
| Create a root | `work-items/store.ts:352` | The named project, checked against the department and for archive |
| Create a sub-Todo | same | Naming a project is refused, with the root's id |
| Edit `department` | `work-items/store.ts:821` | The named project of the new department, else none. Reason `department_moved` |
| Department move, sub-Todos included | `gateway/work-item-department-move-api.ts:184` (uses the edit above) | As above, for the root |
| Assign | `work-items/assignment.ts:89` | Unchanged: a root in a project keeps its department |
| Assign a sub-Todo | same | Its own department may change as today. Its project is its root's |
| Make a sub-Todo | `work-items/reparent.ts:316` | Own row dropped. Reason `reparented` |
| Detach to a root | same | The old root's project when the departments match, else none. Reason `reparented` |
| Reparent under another root | same | No row to write. It reads its new root's |
| Set the project | new | Within the department. Archived projects refused |

Writing a project the Todo already has changes nothing and records nothing.

## Boot

`projectRowsAreSound` refuses only what cannot be repaired: a membership with no such project or no
such Todo. Before it runs, `reconcileProjectMemberships` drops rows that break the rule (an older
build may have moved a Todo) and logs how many. Reads join on both `root_id` and the matching
department, so a stale row written while two builds share a database is never shown.

## Events

`project_changed` joins the kinds in `work-items/event-log.ts:30`, with detail
`{ project, from, reason?, origin? }`. `project` and `from` hold `{ id, ref, name }` or null.
`reason` is `department_moved` or `reparented`, and is absent when a person or session set it.
It bumps the Todo's version, so boards refetch as they do for a sprint change.

A project's own changes emit `company:changed` with `{ entity: "project", action, id, department }`
and no name. Its department decides who receives the frame.

## Read shapes

Compact and full Todo payloads gain one key, always the root's project:

```json
"project": { "id": "prj_…", "ref": "platform.website", "name": "Website", "archived": false }
```

`null` when there is none.

## Board scope (web only)

```ts
type BoardId =
  | { kind: "attention" }
  | { kind: "everything" }
  | { kind: "department"; slug: string }                         // unchanged
  | { kind: "departments"; slugs: readonly string[] }            // two to 20, sorted
  | { kind: "projects"; refs: readonly string[] }                // one to 20, sorted: "platform.website", "platform.-"
  | { kind: "subtree"; rootId: string; depth: SubBoardDepth }    // unchanged
```

One department stays `kind: "department"`, so its key, caches and links are what they are today.
