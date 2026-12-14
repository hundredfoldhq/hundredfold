import type { Database as DatabaseType } from "better-sqlite3";
import type { notifyOperatorChannel } from "../sessions/operator-notification.js";
import { logger } from "../shared/logger.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { fixText, quickFixes } from "./fixes.js";
import { listBusy } from "./placement-store.js";
import { buildSnapshot } from "./snapshot.js";
import type { CalendarConfigSource } from "./store.js";
import { formatDuration } from "./time.js";

/**
 * Deadline warnings (FR-033): told once per change of state. The calendar and the attention list show the state
 * itself; the operator is also told through their channel, and counted as told only when it got there.
 */

export type Notify = typeof notifyOperatorChannel;

interface UntoldRow { todoId: string; title: string; state: "at_risk" | "will_miss"; shortfallMin: number; why: string | null }

const UNTOLD_SQL = `
  SELECT d.todo_id AS todoId, w.title AS title, d.state AS state, d.shortfall_min AS shortfallMin, d.why AS why
    FROM calendar_deadline_states d JOIN work_items w ON w.id = d.todo_id
   WHERE d.owner = ? AND d.state IN ('at_risk', 'will_miss') AND d.told_state IS NOT d.state
   ORDER BY d.todo_id`;

function markTold(db: DatabaseType, todoId: string, state: string): void {
  db.prepare("UPDATE calendar_deadline_states SET told_state = ?, told_at = ? WHERE todo_id = ? AND state = ?")
    .run(state, new Date().toISOString(), todoId, state);
}

export interface WarnContext {
  db: DatabaseType;
  config: CalendarConfigSource;
  now: number;
  notify: Notify;
  /** Warnings on their way, so a second placement does not send one again before the first is answered. */
  sending: Set<string>;
}

function warningText(context: WarnContext, row: UntoldRow): string {
  const { db, config } = context;
  const { snapshot } = buildSnapshot(db, OPERATOR_ASSIGNEE, config);
  const now = new Date(context.now).toISOString();
  const fixes = quickFixes({ snapshot, now, todoId: row.todoId, busyTitles: listBusy(db, OPERATOR_ASSIGNEE) });
  const head = row.state === "will_miss" ? "⚠️ Deadline will be missed" : "⚠️ Deadline at risk";
  const short = row.shortfallMin > 0 ? `, short by ${formatDuration(row.shortfallMin)}` : "";
  const lines = [`${head}: ${row.todoId} ${row.title}`, `${row.why ?? "not enough time before it"}${short}.`];
  if (fixes.length > 0) lines.push(`Quick fixes: ${fixes.map((fix) => fixText(fix, snapshot.timeZone)).join("; ")}.`);
  return lines.join("\n");
}

function tellOperator(context: WarnContext, row: UntoldRow): void {
  const key = `${row.todoId} ${row.state}`;
  if (context.sending.has(key)) return;
  context.sending.add(key);
  context.notify(warningText(context, row), (sent) => {
    context.sending.delete(key);
    if (sent) markTold(context.db, row.todoId, row.state);
  }, "calendar");
}

/** Tell the owner of every deadline that newly is at risk. Another user's warning is the in-app one alone. */
export function sendDeadlineWarnings(context: WarnContext, owner: string): void {
  for (const row of context.db.prepare(UNTOLD_SQL).all(owner) as UntoldRow[]) {
    try {
      if (owner === OPERATOR_ASSIGNEE) tellOperator(context, row);
      else markTold(context.db, row.todoId, row.state);
    } catch (error) {
      context.sending.delete(`${row.todoId} ${row.state}`);
      logger.warn(`[calendar] could not send the deadline warning for ${row.todoId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
