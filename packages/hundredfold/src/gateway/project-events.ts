import { privateBoards, type Visibility } from "../calendar/privacy/readable.js";
import { getSession } from "../sessions/registry.js";
import { sessionScopeDepartment } from "../sessions/session-scope.js";
import { initDb } from "../shared/db.js";
import { boardOfTodo } from "../work-items/board-of.js";
import { getWorkItem, type WorkItemEvent } from "../work-items/store.js";

/**
 * Who may be told a project a Todo's history names (specs/018-todo-projects/data-model.md, Events), and by the same
 * rule the earlier Todo a skip was made for (specs/024-calendar-order, research R6). An event holds ids
 * alone, because a Todo takes its history with it when it moves and a board can be made private later: the name is
 * looked up for each reader, and an event that would tell them of no project is left out.
 */

export interface ProjectName {
  id: string;
  ref: string;
  name: string;
}

/** Whether the reader may be told a project of `department` that the history of `todoId` names. */
export type MayTell = (department: string, todoId: string) => boolean;

/** Whether a Todo is on this board now. */
function onBoard(todoId: string, department: string): boolean {
  const item = getWorkItem(todoId);
  return !!item && boardOfTodo(item) === department;
}

/**
 * What a session is told on top of what it may read: its own department's alone when it is scoped to one, and a
 * private department's only while what named it is still on that board. Handed an old project from a Todo that has
 * left, it would be marked for life and its chat closed to everyone not on that board.
 */
function sessionMayTellOf(sessionId: string, department: string, stillThere: () => boolean): boolean {
  const session = getSession(sessionId);
  const scoped = session ? sessionScopeDepartment(session) : undefined;
  if (scoped && scoped !== department) return false;
  return !privateBoards(initDb()).has(department) || stillThere();
}

export const sessionMayTell = (sessionId: string, department: string, todoId: string): boolean =>
  sessionMayTellOf(sessionId, department, () => onBoard(todoId, department));

/** The same for what is no Todo, a repeating Todo, which is on `boardNow`. */
export function mayTellOn(visibility: Visibility, boardNow: string | undefined): MayTell {
  return (department) => {
    if (!visibility.mayNameBoard(department)) return false;
    const reader = visibility.reader;
    return reader.kind !== "session" || sessionMayTellOf(reader.sessionId, department, () => department === boardNow);
  };
}

/**
 * A gateway caller's: whoever may read the project's department now (a board member, one they hold), and for a session
 * the two limits above.
 */
export function mayTellAs(visibility: Visibility): MayTell {
  return (department, todoId) => {
    if (!visibility.mayNameBoard(department)) return false;
    const reader = visibility.reader;
    return reader.kind !== "session" || sessionMayTell(reader.sessionId, department, todoId);
  };
}

/** A project's id as this reader may be told of it; null when they may not, or for none. */
export function projectName(id: unknown, todoId: string, tell: MayTell): ProjectName | null {
  if (typeof id !== "string") return null;
  const row = initDb().prepare("SELECT department, slug, name FROM projects WHERE id = ?").get(id) as
    { department: string; slug: string; name: string } | undefined;
  return row && tell(row.department, todoId) ? { id, ref: `${row.department}:${row.slug}`, name: row.name } : null;
}

/**
 * A skip's event names the earlier Todo it was skipped for. A reader who may not be told of that one gets null there, not
 * nothing: the move still reads as one of a pair.
 */
function withoutHiddenEarlier(event: WorkItemEvent, tell: MayTell): WorkItemEvent {
  const earlier = event.detail?.skippedFor;
  if (typeof earlier !== "string") return event;
  const item = getWorkItem(earlier);
  if (item && tell(boardOfTodo(item) ?? "", earlier)) return event;
  return { ...event, detail: { ...event.detail, skippedFor: null } as typeof event.detail };
}

/** A Todo's history as this reader may have it: each change of project named, or left out when nothing of it may be. */
export function toldEvents(events: WorkItemEvent[], tell: MayTell): WorkItemEvent[] {
  return events.flatMap((event) => {
    if (event.kind !== "project_changed") return [withoutHiddenEarlier(event, tell)];
    const project = projectName(event.detail?.project, event.workItemId, tell);
    const from = projectName(event.detail?.from, event.workItemId, tell);
    if (!project && !from) return [];
    return [{ ...event, detail: { ...event.detail, project, from } as typeof event.detail }];
  });
}
