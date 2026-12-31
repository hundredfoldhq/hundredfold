import { initDb } from "../shared/db.js";
import { isTodoId } from "../work-items/id.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";

/**
 * A deadline at risk on the operator's calendar is something for the operator to look at (plan call C12), and so is a Todo
 * held there for a choice. With the instance switch off nothing of the calendar shows (C20): the switch is read with each list, and the stored states
 * are left to the repair sweep.
 */

/** Off until the repair service, which holds the live config, hands the switch over. */
let calendarOn = (): boolean => false;

export function readAttentionSwitch(read: () => boolean): void {
  calendarOn = read;
}

/**
 * The operator's held Todos, handed over the same way: working them out reads the calendar's repeats, and the Todo store,
 * which asks for this clause, is loaded before any of that.
 */
let heldTodos = (): readonly string[] => [];

export function readHeldTodos(read: () => readonly string[]): void {
  heldTodos = read;
}

const DEADLINE_AT_RISK_SQL = `(work_items.status NOT IN ('done', 'cancelled') AND EXISTS (
  SELECT 1 FROM calendar_deadline_states d WHERE d.todo_id = work_items.id AND d.owner = '${OPERATOR_ASSIGNEE}'
    AND d.state IN ('at_risk', 'will_miss')))`;

/** Held Todos (research R8). Which they are is worked out as the calendar works it out, and named in the query. */
function heldSql(): string {
  const ids = heldTodos().filter(isTodoId);
  return ids.length > 0 ? `work_items.id IN (${ids.map((id) => `'${id}'`).join(", ")})` : "0";
}

/** A clause of the operator's attention queue, for a query on `work_items`. */
export const calendarAttentionSql = (): string => (calendarOn() ? `(${DEADLINE_AT_RISK_SQL} OR ${heldSql()})` : "0");

export type CalendarLane = "deadline" | "held";

/** Which of these Todos the calendar puts on the operator's desk, and why, in two queries for a whole page of them. */
export function calendarLanesOf(todoIds: readonly string[]): Map<string, CalendarLane> {
  if (!calendarOn()) return new Map();
  const listed = (clause: string) => initDb()
    .prepare(`SELECT work_items.id FROM work_items WHERE work_items.id IN (SELECT value FROM json_each(?)) AND ${clause}`)
    .pluck().all(JSON.stringify(todoIds)) as string[];
  const deadline = listed(DEADLINE_AT_RISK_SQL).map((id) => [id, "deadline"] as const);
  // One that is both says it is held: it gets no time until somebody chooses, so its deadline waits on that.
  return new Map<string, CalendarLane>([...deadline, ...listed(heldSql()).map((id) => [id, "held"] as const)]);
}

/** The calendar's lane, when nothing else has put the Todo on somebody's desk. */
export function calendarLane(todoId: string, page: ReadonlyMap<string, CalendarLane> = calendarLanesOf([todoId])): CalendarLane | null {
  return page.get(todoId) ?? null;
}
