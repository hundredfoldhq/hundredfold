import { initDb } from '../shared/db.js';
import { notUndoSql } from './event-log.js';
import { parseTodoId } from './id.js';

/**
 * A dependency wait: a `blocked` Todo whose block is of kind `dependency`, that
 * was not an escalation, and that still has something open to wait on — an
 * incoming `blocks` edge from a Todo that is not done or cancelled, or an open
 * sub-task.
 *
 * It is the one definition every reader shares, so the card, the recovery
 * classifier, the attention lane and the Needs-you query cannot disagree about
 * whether a person has anything to do. Waiting on other work is not waiting on a
 * person: once the work closes the Todo is either released by
 * `dependency-release.ts` or, when a blocker was cancelled and nothing is open,
 * is no longer a dependency wait and reads as any other stopped Todo does.
 */

/** How many ids `waitingOn` names; a Todo with more is still one wait. */
export const WAITING_ON_CAP = 5;

const TERMINAL_SQL = "('done', 'cancelled')";

/** SQL: the block is a declared-or-derived `dependency` kind that is still in
 *  `blocked`, and its latest move into `blocked` was not the loop breaker's
 *  escalation. `row` is the table or alias of the Todo row under test. */
export function dependencyBlockSql(row: string): string {
  return `(${row}.status = 'blocked'
    AND EXISTS (SELECT 1 FROM work_item_blocks dwb WHERE dwb.work_item_id = ${row}.id AND dwb.kind = 'dependency')
    AND COALESCE((SELECT dwe.kind FROM work_item_events dwe WHERE dwe.work_item_id = ${row}.id AND dwe.to_status = 'blocked' AND ${notUndoSql('dwe')}
                  ORDER BY dwe.created_at DESC, dwe.rowid DESC LIMIT 1), '') <> 'escalated')`;
}

/** SQL: `dependencyBlockSql`, and something open to wait on. */
export function dependencyWaitSql(row: string): string {
  return `(${dependencyBlockSql(row)}
    AND (EXISTS (SELECT 1 FROM work_item_relations dwr JOIN work_items dws ON dws.id = dwr.src_id
                 WHERE dwr.dst_id = ${row}.id AND dwr.kind = 'blocks' AND dws.status NOT IN ${TERMINAL_SQL})
         OR EXISTS (SELECT 1 FROM work_items dwc WHERE dwc.parent_id = ${row}.id AND dwc.status NOT IN ${TERMINAL_SQL})))`;
}

/** What each of these Todos is waiting on: the open incoming blockers, then the
 *  open sub-tasks, at most `WAITING_ON_CAP` ids. ONE query for the whole page,
 *  never per Todo; a Todo that is not a dependency wait has no entry. */
export function dependencyWaitsFor(workItemIds: readonly string[]): Map<string, string[]> {
  const waits = new Map<string, string[]>();
  if (workItemIds.length === 0) return waits;
  const ids = [...new Set(workItemIds.map((id) => parseTodoId(id)))];
  const rows = initDb()
    .prepare(
      `SELECT w.id AS id, o.other AS other FROM work_items w
       JOIN (
         SELECT r.dst_id AS owner, r.src_id AS other, 0 AS grp, r.created_at AS at
           FROM work_item_relations r JOIN work_items s ON s.id = r.src_id
           WHERE r.kind = 'blocks' AND s.status NOT IN ${TERMINAL_SQL}
         UNION ALL
         SELECT c.parent_id AS owner, c.id AS other, 1 AS grp, c.created_at AS at
           FROM work_items c WHERE c.parent_id IS NOT NULL AND c.status NOT IN ${TERMINAL_SQL}
       ) o ON o.owner = w.id
       WHERE w.id IN (${ids.map(() => '?').join(', ')}) AND ${dependencyBlockSql('w')}
       ORDER BY w.id, o.grp, o.at, o.other`,
    )
    .all(...ids) as Array<{ id: string; other: string }>;
  for (const row of rows) {
    const list = waits.get(row.id) ?? [];
    if (list.length < WAITING_ON_CAP) list.push(row.other);
    waits.set(row.id, list);
  }
  return waits;
}

/** The ids one Todo waits on, or undefined when it is not a dependency wait. */
export function dependencyWaitOn(workItemId: string): string[] | undefined {
  return dependencyWaitsFor([workItemId]).get(parseTodoId(workItemId));
}

/** Whether the Todo is a dependency wait. */
export function isDependencyWait(workItemId: string): boolean {
  return dependencyWaitOn(workItemId) !== undefined;
}
