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

/** Which of these Todos have a deadline at risk, in one query for a whole page of them. */
export function deadlineLanesOf(todoIds: readonly string[]): Set<string> {
  const sql = `SELECT work_items.id FROM work_items WHERE work_items.id IN (SELECT value FROM json_each(?)) AND ${DEADLINE_ATTENTION_SQL}`;
  return new Set(initDb().prepare(sql).pluck().all(JSON.stringify(todoIds)) as string[]);
}

/** `deadline` when nothing else has put the Todo on somebody's desk and its deadline is at risk. */
export function deadlineLane(todoId: string, page: ReadonlySet<string> = deadlineLanesOf([todoId])): "deadline" | null {
  return page.has(todoId) ? "deadline" : null;
}
