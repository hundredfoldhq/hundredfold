import type { Database as DatabaseType } from "better-sqlite3";
import { logger } from "../shared/logger.js";

/** Projects: named groups of Todos inside one department (specs/018-todo-projects, data-model.md).
 *
 *  Additive tables, never columns on `work_items`: the exact-shape verifier refuses any drift in an
 *  existing table, so a new table is the only extension a deployed database survives — and an older
 *  build simply ignores them. */

/** `name_key` is the name trimmed, NFKC-normalised and lower-cased, because SQLite's NOCASE folds ASCII alone. */
export const PROJECTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'prj_[0-9a-f]*' AND length(id) = 16),
  department  TEXT NOT NULL REFERENCES departments(slug),
  slug        TEXT NOT NULL CHECK (slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) <= 40),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  name_key    TEXT NOT NULL,
  description TEXT CHECK (description IS NULL OR length(description) <= 2000),
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  archived_at TEXT,
  UNIQUE (department, slug),
  UNIQUE (department, name_key)
)`;

export const PROJECTS_DDL = `${PROJECTS_TABLE_DDL};`;

/** A root's project: at most one, held by top-level Todos only and written by project-membership.ts. */
export const WORK_ITEM_PROJECTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS work_item_projects (
  work_item_id TEXT PRIMARY KEY REFERENCES work_items(id),
  project_id   TEXT NOT NULL REFERENCES projects(id),
  added_at     TEXT NOT NULL
)`;

export const WORK_ITEM_PROJECTS_DDL = `
${WORK_ITEM_PROJECTS_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_wi_projects_project ON work_item_projects(project_id);
`;

/** Boot verification: only what cannot be repaired — a membership with no such project or no such Todo. A row
 *  that merely breaks the rule is dropped before this runs (`reconcileProjectMemberships`). */
export function projectRowsAreSound(db: DatabaseType, isLiveTodo: (id: string) => boolean): boolean {
  const projectIds = new Set(db.prepare("SELECT id FROM projects").pluck().all() as string[]);
  const pairs = db.prepare("SELECT work_item_id, project_id FROM work_item_projects").all() as Array<{
    work_item_id: string;
    project_id: string;
  }>;
  return pairs.every((pair) => isLiveTodo(pair.work_item_id) && projectIds.has(pair.project_id));
}

/** A department an older build made with the name of a project's ref wins over the project: say so at boot. */
export function logProjectRefClashes(db: DatabaseType): void {
  const clashes = db.prepare(
    "SELECT d.slug FROM departments d JOIN projects p ON d.slug = p.department || ':' || p.slug ORDER BY d.slug",
  ).pluck().all() as string[];
  for (const slug of clashes) {
    logger.warn(`[projects] department "${slug}" has the name of a project's ref: the ref reads as the department`);
  }
}
