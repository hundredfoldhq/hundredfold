import { initDb } from "../shared/db.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";

/**
 * A deadline at risk on the operator's calendar is something for the operator to look at (plan call C12). The states
 * are only there while the calendar places it, so this needs no switch of its own.
 */

/** A clause of the operator's attention queue, for a query on `work_items`. */
export const DEADLINE_ATTENTION_SQL = `(work_items.status NOT IN ('done', 'cancelled') AND EXISTS (
  SELECT 1 FROM calendar_deadline_states d WHERE d.todo_id = work_items.id AND d.owner = '${OPERATOR_ASSIGNEE}'
    AND d.state IN ('at_risk', 'will_miss')))`;

/** `deadline` when nothing else has put the Todo on somebody's desk and its deadline is at risk. */
export function deadlineLane(todoId: string): "deadline" | null {
  const found = initDb().prepare(`SELECT 1 FROM work_items WHERE work_items.id = ? AND ${DEADLINE_ATTENTION_SQL}`).get(todoId);
  return found ? "deadline" : null;
}
