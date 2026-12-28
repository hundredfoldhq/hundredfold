import type { Database as DatabaseType } from "better-sqlite3";
import { mayTellAs } from "../gateway/project-events.js";
import { projectsOfTodos } from "../work-items/project-membership.js";
import type { Visibility } from "./privacy/readable.js";
import { toldSeriesProject } from "./series-project.js";
import { readSeries } from "./series.js";

/**
 * The project the calendar names beside a board (specs/018-todo-projects, FR-032): for a reader who may be told it, and
 * only on what already names its board to them (board-hues.ts, after the reply is narrowed).
 */

export interface CalendarProject {
  ref: string;
  name: string;
}

/** The project of each of these Todos, its root's; a Todo in none, or in one the reader may not be told, is left out. */
export function projectsNamed(visibility: Visibility, todoIds: Iterable<string>): Map<string, CalendarProject> {
  const tell = mayTellAs(visibility);
  const named = new Map<string, CalendarProject>();
  for (const [todoId, project] of projectsOfTodos([...new Set(todoIds)])) {
    if (project && tell(project.ref.slice(0, project.ref.lastIndexOf(":")), todoId)) named.set(todoId, { ref: project.ref, name: project.name });
  }
  return named;
}

/**
 * The project of each of these repeats' Todos to come. One whose own project is archived makes them in none, so its
 * days to come name none; one under a Todo reads that Todo's root's, as its Todos will.
 */
export function seriesProjectsNamed(db: DatabaseType, visibility: Visibility, seriesIds: Iterable<string>): Map<string, CalendarProject> {
  const named = new Map<string, CalendarProject>();
  for (const id of new Set(seriesIds)) {
    const series = readSeries(db, id);
    const project = series && toldSeriesProject(db, series, visibility);
    if (project && !(series.parentId === null && project.archived)) named.set(id, { ref: project.ref, name: project.name });
  }
  return named;
}
