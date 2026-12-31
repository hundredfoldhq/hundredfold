import type { Database as DatabaseType } from "better-sqlite3";
import { ownerVisibility } from "../../accounts/member-visibility.js";
import { getSession } from "../../sessions/registry.js";
import { sessionScopeDepartment } from "../../sessions/session-scope.js";
import { scopeDepartmentOfItem } from "../../work-items/department-scope.js";
import { isTodoId } from "../../work-items/id.js";
import { getWorkItem } from "../../work-items/store.js";
import { resolveCalendarOwner, type CalendarCaller } from "../caller.js";
import { privateBoardsCarried } from "../privacy/detect.js";
import { recordMarks } from "../privacy/marks.js";
import { holdsOwnerRole, type Visibility } from "../privacy/readable.js";
import { ownerStanding } from "../series-access.js";
import { readSeries } from "../series.js";
import { scheduleOwnerOf } from "../todo-schedule.js";
import { isSeriesId } from "./rows.js";

/**
 * Which ends of an order a caller may read (research R7). The calendar's routes judge the Todo in their path, and nothing
 * there, nor the department gate, judges the other end; so whoever writes or tells an order asks here, of each end.
 */
export type ReadsEnd = (id: string) => boolean;

/** A Todo that exists and this caller reads; a session held to a department reads that department's and no other. */
function readsTodo(exists: (id: string) => boolean, visibility: Visibility, department: string | null, id: string): boolean {
  if (!isTodoId(id)) return false;
  // With nothing private and no department to hold to, every Todo that exists is read: no need for the whole row.
  if (department === null && !visibility.active) return exists(id);
  const item = getWorkItem(id);
  if (!item || !visibility.canReadTodo(item.id)) return false;
  return department === null || scopeDepartmentOfItem(item, getWorkItem) === department;
}

/** A repeat on a calendar the caller may use, whose board and parent they read. A deleted one is still read. */
function readsSeries(db: DatabaseType, caller: CalendarCaller, visibility: Visibility, id: string): boolean {
  const series = readSeries(db, id);
  if (!series) return false;
  // The operator's own account is `@operator`'s calendar, whichever of the two the repeat names.
  const calendar = scheduleOwnerOf({ owner: series.owner }, { humanAssignee: null });
  if (![calendar, series.owner].some((owner) => resolveCalendarOwner(caller, owner).ok)) return false;
  if (!visibility.canReadBoard(series.board)) return false;
  const lost = caller.kind === "person" && !caller.operator && ownerStanding(db, series.owner, series.board) === "none";
  return !lost && (!series.parentId || visibility.canReadTodo(series.parentId));
}

export function readsEndOf(db: DatabaseType, caller: CalendarCaller, visibility: Visibility): ReadsEnd {
  const department = caller.kind === "session" ? sessionScopeDepartment(getSession(caller.sessionId)) : null;
  const found = db.prepare("SELECT 1 FROM work_items WHERE id = ?");
  const exists = (id: string): boolean => found.get(id) !== undefined;
  return (id) => {
    if (!isSeriesId(id)) return readsTodo(exists, visibility, department, id);
    return department === null && readsSeries(db, caller, visibility, id);
  };
}

/** What a calendar's owner reads of the ends of the orders on it: the plan is theirs to see (FR-045). */
export function ownerReadsEndOf(db: DatabaseType, owner: string): ReadsEnd {
  const caller: CalendarCaller = { kind: "person", slot: owner, operator: holdsOwnerRole(db, owner), actor: owner };
  return readsEndOf(db, caller, ownerVisibility(db, owner));
}

/** The private boards the titles of these ends came from. */
export function boardsOfEnds(db: DatabaseType, ids: readonly string[]): string[] {
  const todos = ids.filter((id) => !isSeriesId(id));
  const boards = ids.filter(isSeriesId).flatMap((id) => readSeries(db, id)?.board ?? []);
  return privateBoardsCarried(db, { todos, boards });
}

/** A session that was given words from these boards carries their marks from then on (FR-078). */
export function markHeard(db: DatabaseType, sessionId: string | undefined, boards: readonly string[]): void {
  if (sessionId) recordMarks(db, sessionId, boards);
}
