import type { Database as DatabaseType } from "better-sqlite3";

/**
 * The store loaded against a throwaway home, for the project suites. Set `HUNDREDFOLD_HOME` before calling: the
 * registry path is resolved as the modules load.
 */
export interface ProjectStore {
  store: typeof import("../store.js");
  transitions: typeof import("../transitions.js");
  projects: typeof import("../projects.js");
  membership: typeof import("../project-membership.js");
  reparent: typeof import("../reparent.js");
  migrate: typeof import("../migrate.js");
  db: DatabaseType;
  /** A project in `department`, made as the operator. */
  project(department: string, name: string): import("../projects.js").Project;
  /** The `project_changed` details of a Todo, oldest first. */
  changes(id: string): Array<Record<string, unknown> | null>;
  /** The Todo's own membership row, shown or not. */
  row(id: string): string | undefined;
}

export async function loadProjectStore(): Promise<ProjectStore> {
  const [store, transitions, projects, membership, reparent, migrate, shared] = await Promise.all([
    import("../store.js"),
    import("../transitions.js"),
    import("../projects.js"),
    import("../project-membership.js"),
    import("../reparent.js"),
    import("../migrate.js"),
    import("../../shared/db.js"),
  ]);
  const db = shared.initDb();
  return {
    store, transitions, projects, membership, reparent, migrate, db,
    project: (department, name) => projects.createProject({ department, name, createdBy: "@operator" }),
    changes: (id) => store.listWorkItemEvents(id).filter((event) => event.kind === "project_changed").map((event) => event.detail),
    row: (id) => db.prepare("SELECT project_id FROM work_item_projects WHERE work_item_id = ?").pluck().get(id) as string | undefined,
  };
}

/** Every membership that breaks the rule: its Todo is not a root, or is in another department than its project. */
export function brokenMemberships(db: DatabaseType): unknown[] {
  return db.prepare(
    `SELECT m.work_item_id, w.parent_id, w.department AS todo_department, p.department AS project_department
       FROM work_item_projects m JOIN work_items w ON w.id = m.work_item_id JOIN projects p ON p.id = m.project_id
      WHERE w.parent_id IS NOT NULL OR w.department IS NOT p.department`,
  ).all();
}
