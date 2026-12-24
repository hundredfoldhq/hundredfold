import type { Database as DatabaseType } from "better-sqlite3";
import { rowToProject, type Project } from "./project-model.js";

/**
 * Reading a ref — `<department>`, `<department>:<project slug>` or `<department>:-` — in the order of
 * specs/018-todo-projects/contracts/http.md. It only reads; whether the caller may read the department it answers
 * is the caller's check.
 */

export interface ProjectRefTarget {
  department: string;
  /** `unnamed`: a plain department, which says nothing about projects. `none`: `:-`, explicitly no project. */
  project: Project | "none" | "unnamed";
}

const exists = (db: DatabaseType, slug: string): boolean =>
  db.prepare("SELECT 1 FROM departments WHERE slug = ?").get(slug) !== undefined;

/** Undefined for text with a colon that names no department and project: it is refused and makes nothing. */
export function readProjectRef(db: DatabaseType, text: string): ProjectRefTarget | undefined {
  const colon = text.lastIndexOf(":");
  // A department registered with a colon wins over reading it as department and project.
  if (colon < 0 || exists(db, text)) return { department: text, project: "unnamed" };
  const department = text.slice(0, colon);
  const slug = text.slice(colon + 1);
  if (!exists(db, department)) return undefined;
  if (slug === "-") return { department, project: "none" };
  const row = db.prepare("SELECT * FROM projects WHERE department = ? AND slug = ?").get(department, slug) as Record<string, unknown> | undefined;
  return row ? { department, project: rowToProject(row) } : undefined;
}

/** What a write is told to do with the project: nothing (undefined), take it out (null), or the project's id. */
export function namedProjectId({ project }: ProjectRefTarget): string | null | undefined {
  if (project === "unnamed") return undefined;
  return project === "none" ? null : project.id;
}
