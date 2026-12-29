import type { Database as DatabaseType } from "better-sqlite3";
import { mayTellOn } from "../gateway/project-events.js";
import { DepartmentArchivedError } from "../work-items/department-archive.js";
import type { WriteProject } from "../gateway/project-ref-request.js";
import { assertMayName, projectIdOfTodo, type TodoProject } from "../work-items/project-membership.js";
import { findProject, ProjectError, type Project } from "../work-items/project-model.js";
import { getWorkItem } from "../work-items/store.js";
import type { Visibility } from "./privacy/readable.js";
import { CalendarError } from "./request.js";
import type { Series } from "./series.js";

/**
 * A repeating Todo's project (specs/018-todo-projects, FR-015). One made on a board keeps the project's id in its
 * template; one that makes its Todos under a Todo holds none, and they are in that Todo's root's.
 */

/** The project the series holds itself, while it is still one of its board's. */
function heldProject(db: DatabaseType, series: Series): Project | undefined {
  const id = series.parentId === null ? series.template.projectId : undefined;
  const project = id ? findProject(db, id) : undefined;
  return project?.department === series.board ? project : undefined;
}

/** The project the series' Todos are in, or would be: its own, or its parent's root's. */
export function seriesProject(db: DatabaseType, series: Series): TodoProject | null {
  const project = series.parentId === null
    ? heldProject(db, series)
    : findProject(db, projectIdOfTodo(db, series.parentId) ?? "");
  return project ? { id: project.id, ref: project.ref, name: project.name, archived: project.archived } : null;
}

/** The same as this reader may be told it. */
export function toldSeriesProject(db: DatabaseType, series: Series, visibility: Visibility): TodoProject | null {
  const project = seriesProject(db, series);
  return project && mayTellOn(visibility, series.board)(series.board, series.parentId ?? "") ? project : null;
}

export interface SeriesProjectProblem {
  code: "project_archived" | "project_unavailable";
  message: string;
}

/**
 * Why the Todos a series makes land in no project though it holds one. Unlike a problem of its board this stops
 * nothing: the Todos are still made.
 */
export function seriesProjectProblem(db: DatabaseType, series: Series): SeriesProjectProblem | undefined {
  if (series.parentId !== null || !series.template.projectId) return undefined;
  const project = heldProject(db, series);
  if (!project) {
    return { code: "project_unavailable", message: "Its project is not on this board, so the Todos it makes are in no project. Choose a project again, or none." };
  }
  return project.archived
    ? { code: "project_archived", message: "Its project is archived, so the Todos it makes are in no project. Give it another project, or none." }
    : undefined;
}

/** A project the series may be given: one of its board, open unless it is the one it has. */
function assertMayGive(db: DatabaseType, projectId: string, series: Series, held: string | undefined): void {
  try {
    assertMayName(db, projectId, series.board, held ?? null);
  } catch (error) {
    if (error instanceof DepartmentArchivedError) throw new CalendarError(409, "todo_department_archived", error.message);
    if (!(error instanceof ProjectError)) throw error;
    throw new CalendarError(error.code === "project_archived" ? 409 : 400, error.code, error.message);
  }
}

export interface ProjectChange {
  /** What the ref in `board` said, when it named a project or `<department>:-`. */
  filed: WriteProject | undefined;
  before: Series;
  next: Series;
}

/**
 * The series a write leaves, with its project: the one its ref names, else the one it had while it stays on its board.
 * One under a Todo holds none, and a ref beside a parent is refused.
 */
export function withSeriesProject(db: DatabaseType, { filed, before, next }: ProjectChange): Series {
  const { projectId: held, ...template } = next.template;
  if (next.parentId !== null) {
    if (filed) {
      const root = getWorkItem(next.parentId)?.rootId ?? next.parentId;
      throw new CalendarError(400, "project_on_subtask",
        `This repeating Todo makes sub-Todos, which are in their top-level Todo's project, so set the project on ${root}`);
    }
    return { ...next, template };
  }
  if (filed?.projectId) assertMayGive(db, filed.projectId, next, held);
  const kept = next.board === before.board ? held : undefined;
  const projectId = filed ? filed.projectId : kept;
  return { ...next, template: projectId ? { ...template, projectId } : template };
}
