import type { Database } from "better-sqlite3";

/**
 * The store loaded against a throwaway home, for the project suites. Set `HUNDREDFOLD_HOME` before calling: the
 * registry path is resolved as the modules load.
 */
export async function loadProjectStore() {
  const [store, transitions, projects, membership, reparent, migrate, shared] = await Promise.all([
    import("../store.js"),
    import("../transitions.js"),
    import("../projects.js"),
    import("../project-membership.js"),
    import("../reparent.js"),
    import("../migrate.js"),
    import("../../shared/db.js"),
  ]);
  const db: Database = shared.initDb();
  return {
    store, transitions, projects, membership, reparent, migrate, db,
    /** A project in `department`, made as the operator. */
    project: (department: string, name: string) => projects.createProject({ department, name, createdBy: "@operator" }),
    /** The `project_changed` details of a Todo, oldest first. */
    changes: (id: string) => store.listWorkItemEvents(id).filter((event) => event.kind === "project_changed").map((event) => event.detail),
    /** The Todo's own membership row, shown or not. */
    row: (id: string) => db.prepare("SELECT project_id FROM work_item_projects WHERE work_item_id = ?").pluck().get(id) as string | undefined,
  };
}

export type ProjectStore = Awaited<ReturnType<typeof loadProjectStore>>;

/** Every membership that breaks the rule: its Todo is not a root, or is in another department than its project. */
export function brokenMemberships(db: ProjectStore["db"]): unknown[] {
  return db.prepare(
    `SELECT m.work_item_id, w.parent_id, w.department AS todo_department, p.department AS project_department
       FROM work_item_projects m JOIN work_items w ON w.id = m.work_item_id JOIN projects p ON p.id = m.project_id
      WHERE w.parent_id IS NOT NULL OR w.department IS NOT p.department`,
  ).all();
}
