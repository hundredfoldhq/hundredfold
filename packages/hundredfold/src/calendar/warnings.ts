import type { Database as DatabaseType } from "better-sqlite3";
import type { notifyOperatorChannel } from "../sessions/operator-notification.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { fixText, quickFixes } from "./fixes.js";
import { holdingBack } from "./orders/between.js";
import { ownerReadsEndOf } from "./orders/readers.js";
import { listBusy } from "./placement-store.js";
import { personSlots, Visibility } from "./privacy/readable.js";
import { buildSnapshot } from "./snapshot.js";
import type { CalendarConfigSource } from "./store.js";
import { formatDuration } from "./time.js";

/**
 * Deadline warnings (FR-033): told once per change of state. The calendar and the attention list show the state
 * itself; the operator is also told through their channel, and counted as told only when it got there.
 *
 * What is newly at risk goes in one message, so a calendar turned on over old deadlines does not send a hundred.
 * Fixes cost many placements each, so only the first few deadlines are given them; the Todo lists the rest. For the
 * same reason a warning that did not get through is not rebuilt at every placement, only once a while has passed.
 *
 * A skippable occurrence of a repeating Todo is not warned of: it is skipped when the next one is due (FR-045). That
 * holds while its repeat is paused too. Once the repeat is deleted nothing skips what it left open, so that is warned of.
 */

export type Notify = typeof notifyOperatorChannel;

/** Deadlines named in one message; any more wait for the next placement or sweep. */
const NAMED = 20;
const WITH_FIXES = 3;
const RETRY_AFTER_MS = 5 * 60_000;

interface UntoldRow { todoId: string; title: string; state: "at_risk" | "will_miss"; shortfallMin: number; why: string | null }

const UNTOLD_SQL = `
  SELECT d.todo_id AS todoId, w.title AS title, d.state AS state, d.shortfall_min AS shortfallMin, d.why AS why
    FROM calendar_deadline_states d JOIN work_items w ON w.id = d.todo_id
   WHERE d.owner = ? AND d.state IN ('at_risk', 'will_miss') AND d.told_state IS NOT d.state
     AND NOT EXISTS (SELECT 1 FROM calendar_occurrences o JOIN calendar_series s ON s.id = o.series_id
                      WHERE o.todo_id = d.todo_id AND o.kind = 'skippable' AND s.ended_at IS NULL)
   ORDER BY d.state DESC, w.due_at, d.todo_id`;

function markTold(db: DatabaseType, row: UntoldRow): void {
  db.prepare("UPDATE calendar_deadline_states SET told_state = ?, told_at = ? WHERE todo_id = ? AND state = ?")
    .run(row.state, new Date().toISOString(), row.todoId, row.state);
}

export interface WarnContext {
  db: DatabaseType;
  config: CalendarConfigSource;
  now: number;
  notify: Notify;
  /** Warnings on their way, so a second placement does not send one again before the first is answered. */
  sending: Set<string>;
  /** Set after a failed delivery: nothing is tried again before then. */
  retry: { after: number };
}

/** The channel is the operator's, so a warning names only what the operator may read (FR-073). */
const operatorReader = (db: DatabaseType): Visibility =>
  new Visibility(db, () => ({ kind: "person", slots: personSlots(db, undefined) }));

/** A line of quick fixes for each of the Todos named, on the calendar as it stands. */
function fixLines(context: WarnContext, rows: readonly UntoldRow[]): Map<string, string> {
  const { db, config } = context;
  const { snapshot } = buildSnapshot(db, OPERATOR_ASSIGNEE, config, undefined, context.now);
  const now = new Date(context.now).toISOString();
  const busyTitles = listBusy(db, OPERATOR_ASSIGNEE);
  const operator = operatorReader(db);
  return new Map(rows.map((row) => {
    const fixes = quickFixes({
      snapshot, now, todoId: row.todoId, busyTitles, mayUnpin: (todoId) => operator.canReadTodo(todoId),
      holding: holdingBack(db, snapshot, row.todoId, ownerReadsEndOf(db, OPERATOR_ASSIGNEE)),
    });
    const line = fixes.length > 0 ? `Quick fixes: ${fixes.map((fix) => fixText(fix, snapshot.timeZone)).join("; ")}.` : "";
    return [row.todoId, line];
  }));
}

function entryText(row: UntoldRow, fixes: string | undefined): string {
  const head = row.state === "will_miss" ? "Deadline will be missed" : "Deadline at risk";
  const short = row.shortfallMin > 0 ? `, short by ${formatDuration(row.shortfallMin)}` : "";
  return [`⚠️ ${head}: ${row.todoId} ${row.title}`, `${row.why ?? "not enough time before it"}${short}.`, fixes]
    .filter(Boolean).join("\n");
}

function warningText(context: WarnContext, rows: readonly UntoldRow[], waiting: number): string {
  const fixes = fixLines(context, rows.slice(0, WITH_FIXES));
  const entries = rows.map((row) => entryText(row, fixes.get(row.todoId)));
  if (waiting > 0) entries.push(`${waiting} more are on the calendar and follow in the next warning.`);
  return entries.join("\n\n");
}

const keyOf = (row: UntoldRow): string => `${row.todoId} ${row.state}`;

function tellOperator(context: WarnContext, untold: readonly UntoldRow[]): void {
  const fresh = untold.filter((row) => !context.sending.has(keyOf(row)));
  const named = fresh.slice(0, NAMED);
  if (named.length === 0 || context.now < context.retry.after) return;
  const message = warningText(context, named, fresh.length - named.length);
  for (const row of named) context.sending.add(keyOf(row));
  context.notify(message, (sent) => {
    context.retry.after = sent ? 0 : context.now + RETRY_AFTER_MS;
    for (const row of named) {
      context.sending.delete(keyOf(row));
      if (sent) markTold(context.db, row);
    }
  }, "calendar", `deadline warning for ${named.map((row) => row.todoId).join(", ")}`);
}

function operatorReadable(db: DatabaseType, rows: readonly UntoldRow[]): UntoldRow[] {
  const operator = operatorReader(db);
  return rows.filter((row) => operator.canReadTodo(row.todoId));
}

/** Tell the owner of every deadline that newly is at risk. Another user's warning is the in-app one alone. */
export function sendDeadlineWarnings(context: WarnContext, owner: string): void {
  const rows = context.db.prepare(UNTOLD_SQL).all(owner) as UntoldRow[];
  if (owner === OPERATOR_ASSIGNEE) tellOperator(context, operatorReadable(context.db, rows));
  else for (const row of rows) markTold(context.db, row);
}
