import type { Database as DatabaseType } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import { keepProjectPeople } from "../notes/human/chat-people.js";
import { logger } from "../shared/logger.js";
import { assertDepartmentTakesNewTodos } from "./department-archive.js";
import { parseTodoId } from "./id.js";
import { holdLiveSignalsUntilCommit } from "./live-events.js";
import type { WriteOrigin } from "./origin.js";
import { findProject, ProjectError, type Project } from "./project-model.js";
import { appendWorkItemEvent, type UpdateWorkItemInput, type WorkItem } from "./store.js";

/**
 * Which project a Todo is in, and the one writer of `work_item_projects`.
 *
 * The rule (specs/018-todo-projects/data-model.md): every row's Todo is a root, and the Todo's department equals
 * its project's. Only roots hold a row; a sub-Todo reads its root's. Every write that can change a root's
 * department or parent settles the project inside its own transaction.
 */

export type ProjectChangeReason = "department_moved" | "reparented" | "series_project_unavailable";

/** A Todo's project as a row of a Todo names it. */
export type TodoProject = Pick<Project, "id" | "ref" | "name" | "archived">;

/** The project a Todo reads: its root's row, while the two still agree on the department. */
const SHOWN_SQL = `FROM work_items w
  JOIN work_items r ON r.id = w.root_id
  JOIN work_item_projects m ON m.work_item_id = r.id
  JOIN projects p ON p.id = m.project_id AND p.department = r.department`;

export function projectIdOfTodo(db: DatabaseType, id: string): string | null {
  return (db.prepare(`SELECT p.id ${SHOWN_SQL} WHERE w.id = ?`).pluck().get(id) as string | undefined) ?? null;
}

/** Batch form for list payloads: ONE query for the page. Every requested id is in the Map, null when in none. */
export function projectsOfTodos(workItemIds: readonly string[]): Map<string, TodoProject | null> {
  const ids = workItemIds.map((id) => parseTodoId(id));
  const found = new Map<string, TodoProject | null>(ids.map((id) => [id, null]));
  if (ids.length === 0) return found;
  const rows = initDb().prepare(
    `SELECT w.id AS work_item_id, p.id, p.department, p.slug, p.name, p.archived_at ${SHOWN_SQL} WHERE w.id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(ids)) as Array<{ work_item_id: string; id: string; department: string; slug: string; name: string; archived_at: string | null }>;
  for (const row of rows) {
    found.set(row.work_item_id, { id: row.id, ref: `${row.department}:${row.slug}`, name: row.name, archived: row.archived_at !== null });
  }
  return found;
}

export function projectOfTodo(workItemId: string): TodoProject | null {
  return projectsOfTodos([workItemId]).get(parseTodoId(workItemId)) ?? null;
}

/** A Todo's project as the board walk's view and a hook's payload carry it: its ref and name, or null. */
export function projectRefOfTodo(workItemId: string): Pick<TodoProject, "ref" | "name"> | null {
  const project = projectOfTodo(workItemId);
  return project && { ref: project.ref, name: project.name };
}

/** Every Todo that reads this project, for a query that orders by it without a lookup per row. */
export function todoIdsInProject(db: DatabaseType, projectId: string): string[] {
  return db.prepare(`SELECT w.id ${SHOWN_SQL} WHERE p.id = ?`).pluck().all(projectId) as string[];
}

const onSubtask = (subject: string, rootId: string): ProjectError =>
  new ProjectError("project_on_subtask", `${subject}; sub-Todos are in their top-level Todo's project, so set the project on ${rootId}`);

/** Why a project cannot be named for a Todo of `department`. The one already held needs no leave to stay. */
export function assertMayName(db: DatabaseType, projectId: string, department: string | null, held: string | null): void {
  const project = findProject(db, projectId);
  if (!project || project.department !== department) {
    throw new ProjectError("project_unknown", `no project ${projectId} in ${department ? `department "${department}"` : "a Todo with no department"}`);
  }
  if (projectId === held) return;
  if (project.archived) throw new ProjectError("project_archived", `project ${project.ref} is archived and takes no new Todos`);
  assertDepartmentTakesNewTodos(db, department);
}

/** The create-time refusals, before the allocator: a refused create must not burn a Todo number. */
export function assertCreateMayFile(db: DatabaseType, parent: WorkItem | undefined, department: string | null, projectId: string | null | undefined): void {
  if (projectId === undefined) return;
  if (parent) throw onSubtask("a new sub-Todo cannot take its own project", parent.rootId);
  if (projectId !== null) assertMayName(db, projectId, department, null);
}

function writeRow(db: DatabaseType, id: string, projectId: string | null): void {
  if (projectId === null) {
    db.prepare("DELETE FROM work_item_projects WHERE work_item_id = ?").run(id);
    return;
  }
  db.prepare(
    `INSERT INTO work_item_projects (work_item_id, project_id, added_at) VALUES (?, ?, ?)
     ON CONFLICT(work_item_id) DO UPDATE SET project_id = excluded.project_id, added_at = excluded.added_at
     WHERE work_item_projects.project_id != excluded.project_id`,
  ).run(id, projectId, new Date().toISOString());
}

export interface ProjectSettle {
  id: string;
  /** The project the Todo read before this write: `projectIdOfTodo`, taken in the same transaction. */
  before: string | null;
  /** The project the write names: an id, null for none, undefined when it names none. */
  named?: string | null;
  actor: string | null;
  origin?: WriteOrigin;
  /** Why, when the change is a side effect of the write. */
  reason?: ProjectChangeReason;
  /** `companion` when the write has already bumped the Todo's version, `state` when the event must. */
  versionEffect: "state" | "companion";
}

function record({ id, before, actor, origin, reason, versionEffect }: ProjectSettle, after: string | null): void {
  appendWorkItemEvent({
    workItemId: id,
    kind: "project_changed",
    actor,
    // Ids only, never a name: a Todo takes its history with it, off a private board too.
    detail: { project: after, from: before, ...(reason ? { reason } : {}), ...(origin ? { origin } : {}) },
    versionEffect,
  });
}

/** A root's row after the write: the project named, else the one it read while it is still in the Todo's department. */
function rootProject(db: DatabaseType, department: string | null, { named, before }: ProjectSettle): string | null {
  if (named !== undefined) {
    if (named !== null) assertMayName(db, named, department, before);
    return named;
  }
  if (before === null) return null;
  return findProject(db, before)?.department === department ? before : null;
}

/**
 * Bring a Todo's membership into line with the rule, after the write that may have broken it and inside its
 * transaction. Returns the project the Todo now reads. A write that changes nothing records nothing.
 */
export function settleProject(db: DatabaseType, settle: ProjectSettle): string | null {
  const todo = db.prepare("SELECT parent_id, root_id, department FROM work_items WHERE id = ?").get(settle.id) as
    | { parent_id: string | null; root_id: string; department: string | null }
    | undefined;
  if (!todo) throw new ProjectError("todo_not_found", `Todo ${settle.id} not found`);
  let after: string | null;
  if (todo.parent_id === null) {
    after = rootProject(db, todo.department, settle);
    writeRow(db, settle.id, after);
  } else {
    if (settle.named !== undefined) throw onSubtask(`${settle.id} is a sub-Todo`, todo.root_id);
    writeRow(db, settle.id, null);
    after = projectIdOfTodo(db, settle.id);
  }
  if (after !== settle.before) {
    // For notes, the chats on this Todo, and below it, keep the writers of the project it has left.
    if (settle.before !== null) keepProjectPeople(db, settle.id, settle.before);
    record(settle, after);
  }
  return after;
}

/**
 * The edit paths' settle. A new department takes the Todo out of its project unless the edit names one of the new
 * department; returns whether the project the Todo reads changed.
 */
export function settleProjectAfterEdit(
  db: DatabaseType,
  current: WorkItem,
  input: UpdateWorkItemInput,
  by: { before: string | null; actor: string | null; origin?: WriteOrigin },
): boolean {
  if (input.department === undefined && input.projectId === undefined) return false;
  const moved = input.department !== undefined && input.department !== current.department;
  const after = settleProject(db, {
    id: current.id, named: input.projectId, ...by,
    ...(moved ? { reason: "department_moved" as const } : {}),
    versionEffect: "companion",
  });
  return after !== by.before;
}

/** Whether an edit's `projectId` asks for anything. On a sub-Todo it always does: to be refused. */
export function projectEditChanges(db: DatabaseType, current: WorkItem, projectId: string | null | undefined): boolean {
  if (projectId === undefined) return false;
  return current.parentId !== null || projectId !== projectIdOfTodo(db, current.id);
}

/**
 * Put a top-level Todo in a project of its department, or take it out with null. A sub-Todo is refused, naming its
 * root. Returns the project it now reads; a call that changes nothing writes nothing.
 */
export function setWorkItemProject(workItemId: string, projectId: string | null, actor: string, origin?: WriteOrigin): { project: TodoProject | null; changed: boolean } {
  const db = initDb();
  const id = parseTodoId(workItemId);
  const txn = db.transaction((): boolean => {
    const before = projectIdOfTodo(db, id);
    return settleProject(db, { id, before, named: projectId, actor, origin, versionEffect: "state" }) !== before;
  });
  const changed = holdLiveSignalsUntilCommit(() => txn.immediate());
  return { project: projectOfTodo(id), changed };
}

/** The series' project, while it is open and in the Todo's department. */
function usableProject(db: DatabaseType, projectId: string, id: string): boolean {
  return db.prepare(
    `SELECT 1 FROM projects p JOIN work_items w ON w.id = ? AND w.department = p.department
      WHERE p.id = ? AND p.archived_at IS NULL`,
  ).get(id, projectId) !== undefined;
}

/**
 * File the Todo a repeating Todo has just made in the series' project. One made under a Todo is a sub-Todo and
 * reads its root's. A project that is archived, elsewhere or gone leaves the Todo in none, and its history says so.
 */
export function fileOccurrence({ id, projectId, actor }: { id: string; projectId: string | null | undefined; actor: string }): void {
  if (!projectId) return;
  const db = initDb();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM work_items WHERE id = ? AND parent_id IS NULL").get(id) === undefined) return;
    if (usableProject(db, projectId, id)) {
      settleProject(db, { id, before: projectIdOfTodo(db, id), named: projectId, actor, versionEffect: "state" });
    } else {
      record({ id, before: projectId, actor, reason: "series_project_unavailable", versionEffect: "state" }, null);
    }
  })();
}

/**
 * Boot: drop the rows that break the rule. An older build moves a Todo without knowing of its membership, so this
 * repairs rather than refuses, and says how many it dropped.
 */
export function reconcileProjectMemberships(db: DatabaseType): number {
  const breaking = db.prepare(
    `SELECT m.work_item_id AS todoId, m.project_id AS projectId FROM work_item_projects m
       JOIN work_items w ON w.id = m.work_item_id
       JOIN projects p ON p.id = m.project_id
      WHERE w.parent_id IS NOT NULL OR w.department IS NOT p.department`,
  ).all() as Array<{ todoId: string; projectId: string }>;
  // The chats on them keep the project's writers, as for a move made here (specs/025-notes-canvas, T012). A database
  // with no chats yet has none to keep them on.
  const chats = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get() !== undefined;
  const drop = db.prepare("DELETE FROM work_item_projects WHERE work_item_id = ?");
  let dropped = 0;
  for (const { todoId, projectId } of breaking) {
    if (chats) keepProjectPeople(db, todoId, projectId);
    dropped += drop.run(todoId).changes;
  }
  if (dropped > 0) logger.warn(`[projects] dropped ${dropped} project membership(s) that no longer fit their Todo`);
  return dropped;
}
