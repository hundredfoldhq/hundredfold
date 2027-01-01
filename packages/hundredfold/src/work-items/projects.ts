import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { recordText, type TextWriters } from "../notes/human/authors.js";
import { initDb } from "../shared/db.js";
import { assertDepartmentTakesNewTodos } from "./department-archive.js";
import { findProject, ProjectError, rowToProject, type Project } from "./project-model.js";
import { ensureDepartmentRegistered } from "./store.js";

export { ProjectError, type Project, type ProjectErrorCode } from "./project-model.js";

/**
 * Making and managing projects. A project organises a department's Todos and grants nothing; who may call these is
 * the routes' business. Which Todo is in which project is project-membership.ts.
 */

export const PROJECT_NAME_MAX = 80;
export const PROJECT_DESCRIPTION_MAX = 2000;
/** Short enough that a `-999999` suffix still fits the 40 the column allows. */
const SLUG_STEM_MAX = 34;

export interface ProjectSummary extends Project {
  /** Todos in it, sub-Todos included, that are neither done nor cancelled. */
  openTodos: number;
  /** Every Todo in it, sub-Todos included. */
  todos: number;
}

const characters = (text: string): number => [...text].length;

/** The name as stored, and the key it is unique by: SQLite's NOCASE folds ASCII alone. */
function readName(raw: string): { name: string; key: string } {
  const name = raw.trim();
  // No control characters: SQLite's length() stops at a NUL, and a name goes into one line of a list or a brief.
  if (!name || characters(name) > PROJECT_NAME_MAX || /\p{Cc}/u.test(name)) {
    throw new ProjectError("project_invalid_name", `a project name is 1 to ${PROJECT_NAME_MAX} characters on one line`);
  }
  return { name, key: name.normalize("NFKC").toLowerCase() };
}

function readDescription(raw: string | null | undefined): string | null {
  const description = raw?.trim() || null;
  if (description && characters(description) > PROJECT_DESCRIPTION_MAX) {
    throw new ProjectError("project_invalid_description", `a project description is at most ${PROJECT_DESCRIPTION_MAX} characters`);
  }
  return description;
}

function assertNameFree(db: DatabaseType, department: string, name: { name: string; key: string }, except?: string): void {
  const holder = db.prepare("SELECT id FROM projects WHERE department = ? AND name_key = ?").pluck().get(department, name.key);
  if (holder !== undefined && holder !== except) {
    throw new ProjectError("project_name_taken", `${department} already has a project named "${name.name}"`);
  }
}

/** Made once, from the first name. Taken, or a ref that is an existing department's name, takes the next suffix. */
function freeSlug(db: DatabaseType, department: string, name: string): string {
  const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, SLUG_STEM_MAX).replace(/-+$/, "") || "project";
  const taken = db.prepare(
    "SELECT 1 FROM projects WHERE department = ? AND slug = ? UNION ALL SELECT 1 FROM departments WHERE slug = ? LIMIT 1",
  );
  let slug = stem;
  for (let n = 2; taken.get(department, slug, `${department}:${slug}`) !== undefined; n++) slug = `${stem}-${n}`;
  return slug;
}

export function createProject(input: { department: string; name: string; description?: string | null; createdBy: string; writers?: TextWriters }): Project {
  const db = initDb();
  const name = readName(input.name);
  const description = readDescription(input.description);
  const { department, createdBy } = input;
  const id = `prj_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  return db.transaction((): Project => {
    assertDepartmentTakesNewTodos(db, department);
    ensureDepartmentRegistered(department);
    assertNameFree(db, department, name);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (id, department, slug, name, name_key, description, created_by, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(id, department, freeSlug(db, department, name.name), name.name, name.key, description, createdBy, now, now);
    recordText(db, { kind: "project", ref: id }, null, [name.name, description], input.writers);
    return findProject(db, id)!;
  }).immediate();
}

function requireProject(db: DatabaseType, id: string): Project {
  const project = findProject(db, id);
  if (!project) throw new ProjectError("project_not_found", `project ${id} not found`);
  return project;
}

/** Rename or describe. The slug stays, so a ref and a link keep working. */
export function updateProject(id: string, patch: { name?: string; description?: string | null }, writers?: TextWriters): Project {
  const db = initDb();
  return db.transaction((): Project => {
    const current = requireProject(db, id);
    const name = readName(patch.name ?? current.name);
    const description = patch.description === undefined ? current.description : readDescription(patch.description);
    recordText(db, { kind: "project", ref: id }, [current.name, current.description], [name.name, description], writers);
    if (name.name === current.name && description === current.description) return current;
    assertNameFree(db, current.department, name, id);
    db.prepare("UPDATE projects SET name = ?, name_key = ?, description = ?, updated_at = ? WHERE id = ?")
      .run(name.name, name.key, description, new Date().toISOString(), id);
    return findProject(db, id)!;
  }).immediate();
}

function writeArchived(db: DatabaseType, id: string, archivedAt: string | null): Project {
  db.prepare("UPDATE projects SET archived_at = ?, updated_at = ? WHERE id = ?").run(archivedAt, new Date().toISOString(), id);
  return findProject(db, id)!;
}

/**
 * Stop new Todos entering it. Nothing else changes: its Todos stay in it, and its name and slug stay taken. With
 * open Todos it is refused, giving the count, until `confirm` says so.
 */
export function archiveProject(id: string, { confirm = false }: { confirm?: boolean } = {}): Project {
  const db = initDb();
  return db.transaction((): Project => {
    const current = requireProject(db, id);
    if (current.archived) return current;
    const { openTodos } = getProject(id)!;
    if (openTodos > 0 && !confirm) {
      throw new ProjectError("project_has_open_todos", `${current.ref} still has ${openTodos} open Todo(s): confirm to archive it anyway`, openTodos);
    }
    return writeArchived(db, id, new Date().toISOString());
  }).immediate();
}

export function unarchiveProject(id: string): Project {
  const db = initDb();
  return db.transaction((): Project => {
    const current = requireProject(db, id);
    return current.archived ? writeArchived(db, id, null) : current;
  }).immediate();
}

/** Projects with their counts in one query. A membership that no longer fits its Todo counts nowhere. */
function summaries(where: string, values: unknown[]): ProjectSummary[] {
  const rows = initDb().prepare(
    `WITH members AS (
       SELECT m.project_id, r.id AS root_id FROM work_item_projects m
         JOIN projects held ON held.id = m.project_id
         JOIN work_items r ON r.id = m.work_item_id AND r.parent_id IS NULL AND r.department = held.department
     )
     SELECT projects.*, COUNT(w.id) AS todos,
            COALESCE(SUM(CASE WHEN w.status NOT IN ('done','cancelled') THEN 1 ELSE 0 END), 0) AS open_todos
       FROM projects
       LEFT JOIN members ON members.project_id = projects.id
       LEFT JOIN work_items w ON w.root_id = members.root_id
       ${where}
      GROUP BY projects.id
      ORDER BY projects.department, projects.name_key`,
  ).all(...values) as Record<string, unknown>[];
  return rows.map((row) => ({ ...rowToProject(row), openTodos: Number(row.open_todos), todos: Number(row.todos) }));
}

export function getProject(id: string): ProjectSummary | undefined {
  return summaries("WHERE projects.id = ?", [id])[0];
}

/** By department, then name. Without `includeArchived`, neither archived projects nor those of an archived department. */
export function listProjects({ department, includeArchived = false }: { department?: string; includeArchived?: boolean } = {}): ProjectSummary[] {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (department !== undefined) {
    conditions.push("projects.department = ?");
    values.push(department);
  }
  if (!includeArchived) {
    conditions.push("projects.archived_at IS NULL AND projects.department NOT IN (SELECT slug FROM department_archives)");
  }
  return summaries(conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "", values);
}
