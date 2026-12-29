import type { Database as DatabaseType } from "better-sqlite3";

/** A project's row and the errors of writing one, shared by the modules that read, file and manage projects. */

export interface Project {
  id: string;
  /** `<department>:<slug>`. */
  ref: string;
  department: string;
  slug: string;
  name: string;
  description: string | null;
  archived: boolean;
  archivedAt: string | null;
  /** `@operator` or `user:<id>`. */
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type ProjectErrorCode =
  | "project_invalid_name"
  | "project_invalid_description"
  | "project_name_taken"
  | "project_has_open_todos"
  /** A project managed by id that does not exist. */
  | "project_not_found"
  /** A project named for a Todo that does not exist, or is not in the Todo's department. */
  | "project_unknown"
  | "project_archived"
  | "project_on_subtask"
  | "todo_not_found";

export class ProjectError extends Error {
  /** With `project_has_open_todos`: how many. */
  readonly openTodos?: number;
  constructor(readonly code: ProjectErrorCode, message: string, openTodos?: number) {
    super(message);
    this.name = "ProjectError";
    if (openTodos !== undefined) this.openTodos = openTodos;
  }
}

export function rowToProject(row: Record<string, unknown>): Project {
  const department = row.department as string;
  const slug = row.slug as string;
  const archivedAt = (row.archived_at as string | null) ?? null;
  return {
    id: row.id as string,
    ref: `${department}:${slug}`,
    department,
    slug,
    name: row.name as string,
    description: (row.description as string | null) ?? null,
    archived: archivedAt !== null,
    archivedAt,
    createdBy: row.created_by as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

export function findProject(db: DatabaseType, id: string): Project | undefined {
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  return row ? rowToProject(row) : undefined;
}
