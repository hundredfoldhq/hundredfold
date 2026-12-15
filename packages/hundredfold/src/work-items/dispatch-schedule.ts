import type { Database as DatabaseType } from "better-sqlite3";
import { startInstant } from "../calendar/start-instant.js";
import { CALENDAR_OF_TODO_SQL } from "../calendar/todo-schedule.js";

/** A scheduled dispatch: a Todo's start date plus an "arm" bit saying "start the Todo Dispatcher when it arrives".
 *
 *  The time is when the Todo's start date (`work_item_start_dates`) begins and nothing else, so moving the start date
 *  moves the dispatch and there is one source of truth. A whole day begins at its midnight on the Todo's calendar
 *  (`calendar/start-instant.ts`), which no stored instant says, so what is due is judged here and not in SQL. This table holds only the arm: who armed it and for which account.
 *  Like the start date it is an additive side table, never a `work_items` column (the exact-shape verifier refuses
 *  drift in an existing table, and an older build simply ignores the table). A row means "armed"; deleting it is both
 *  how a dispatch is cancelled and how the firing ticker claims it, so a dispatch fires at most once.
 *
 *  An armed row whose Todo has no start date is not a dispatch (an older build can clear a start date without knowing
 *  about this table); `dropOrphanDispatchSchedules` removes it at boot and on every tick. */
export const WORK_ITEM_DISPATCH_SCHEDULES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS work_item_dispatch_schedules (
  work_item_id TEXT PRIMARY KEY REFERENCES work_items(id) ON DELETE CASCADE,
  armed_by     TEXT NOT NULL,
  user_id      TEXT,
  created_at   TEXT NOT NULL
)`;

export const WORK_ITEM_DISPATCH_SCHEDULES_DDL = `
${WORK_ITEM_DISPATCH_SCHEDULES_TABLE_DDL};
`;

/** What the Todo payload says about an armed dispatch: when, and who armed it (`operator` or `session:<id>`). */
export interface ScheduledDispatchView {
  at: string;
  by: string;
}

/** An armed dispatch whose start date has arrived. */
export interface DueDispatchSchedule {
  workItemId: string;
  armedBy: string;
  userId: string | null;
  at: string;
}

interface JoinedRow {
  work_item_id: string;
  armed_by: string;
  user_id: string | null;
  start_at: string;
  date_only: number;
  calendar: string;
}

/** The armed dispatches, each with its start date as stored, whether that is a whole day, and whose calendar the Todo is on. */
const joinedSql = (): string => `
  SELECT ds.work_item_id, ds.armed_by, ds.user_id, sd.start_at, ${CALENDAR_OF_TODO_SQL} AS calendar,
         EXISTS (SELECT 1 FROM todo_time_precision p WHERE p.todo_id = ds.work_item_id AND p.field = 'start') AS date_only
    FROM work_item_dispatch_schedules ds
    JOIN work_item_start_dates sd ON sd.work_item_id = ds.work_item_id
    JOIN work_items ON work_items.id = ds.work_item_id
    LEFT JOIN todo_schedule ts ON ts.todo_id = ds.work_item_id`;

function scheduleOf(db: DatabaseType, row: JoinedRow): DueDispatchSchedule {
  const at = startInstant(db, { startAt: row.start_at, dateOnly: row.date_only === 1, owner: row.calendar });
  return { workItemId: row.work_item_id, armedBy: row.armed_by, userId: row.user_id, at };
}

const viewOf = ({ at, armedBy }: DueDispatchSchedule): ScheduledDispatchView => ({ at, by: armedBy });

const armedDispatches = (db: DatabaseType): DueDispatchSchedule[] =>
  (db.prepare(joinedSql()).all() as JoinedRow[]).map((row) => scheduleOf(db, row));

/** Arm the dispatch (or re-arm it under a new owner). The start date is written by the caller, in the same transaction. */
export function armDispatchSchedule(db: DatabaseType, workItemId: string, armedBy: string, userId: string | null, now = new Date()): void {
  db.prepare(
    `INSERT INTO work_item_dispatch_schedules (work_item_id, armed_by, user_id, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(work_item_id) DO UPDATE SET armed_by = excluded.armed_by, user_id = excluded.user_id, created_at = excluded.created_at`,
  ).run(workItemId, armedBy, userId, now.toISOString());
}

/** Remove the arm, keeping the start date. True when there was one. */
export function disarmDispatchSchedule(db: DatabaseType, workItemId: string): boolean {
  return db.prepare("DELETE FROM work_item_dispatch_schedules WHERE work_item_id = ?").run(workItemId).changes > 0;
}

/** The armed dispatch on one Todo, or undefined. */
export function scheduledDispatchOf(db: DatabaseType, workItemId: string): ScheduledDispatchView | undefined {
  const row = db.prepare(`${joinedSql()} WHERE ds.work_item_id = ?`).get(workItemId) as JoinedRow | undefined;
  return row && viewOf(scheduleOf(db, row));
}

/** The armed dispatches among `ids`, in one query for a page of Todos. */
export function scheduledDispatchesOf(db: DatabaseType, ids: readonly string[]): Map<string, ScheduledDispatchView> {
  const found = new Map<string, ScheduledDispatchView>();
  for (let offset = 0; offset < ids.length; offset += 400) {
    const slice = ids.slice(offset, offset + 400);
    const rows = db.prepare(`${joinedSql()} WHERE ds.work_item_id IN (${slice.map(() => "?").join(",")})`).all(...slice) as JoinedRow[];
    for (const row of rows) found.set(row.work_item_id, viewOf(scheduleOf(db, row)));
  }
  return found;
}

const byTime = (one: DueDispatchSchedule, other: DueDispatchSchedule): number =>
  one.at.localeCompare(other.at) || one.workItemId.localeCompare(other.workItemId);

const isDue = (row: DueDispatchSchedule, now: Date): boolean => Date.parse(row.at) <= now.getTime();

/** Armed dispatches whose start date has begun by `now`, earliest first. */
export function listDueDispatchSchedules(db: DatabaseType, now: Date): DueDispatchSchedule[] {
  return armedDispatches(db).filter((row) => isDue(row, now)).sort(byTime);
}

/** When the earliest armed dispatch is due, as epoch ms; undefined when nothing is armed. */
export function nextDispatchScheduleAt(db: DatabaseType): number | undefined {
  const times = armedDispatches(db).map((row) => Date.parse(row.at)).filter(Number.isFinite);
  return times.length > 0 ? Math.min(...times) : undefined;
}

/** Claim a dispatch to fire it: delete its arm, in one transaction that first re-reads the start date, so it fires at most
 *  once however many tickers (or gateway processes) raced for it, and not at all when the date was moved ahead (or the arm
 *  cancelled) after the caller listed it. Returns the row as it was claimed, or undefined when somebody else holds it. */
export function claimDispatchSchedule(db: DatabaseType, workItemId: string, now: Date): DueDispatchSchedule | undefined {
  return db.transaction((): DueDispatchSchedule | undefined => {
    const found = db.prepare(`${joinedSql()} WHERE ds.work_item_id = ?`).get(workItemId) as JoinedRow | undefined;
    const row = found && scheduleOf(db, found);
    if (!row || !isDue(row, now)) return undefined;
    const removed = db.prepare("DELETE FROM work_item_dispatch_schedules WHERE work_item_id = ?").run(workItemId);
    return removed.changes === 1 ? row : undefined;
  }).immediate();
}

/** Boot verification: an arm with no start date behind it is not a dispatch, so it is dropped rather than refused (an older
 *  build may have cleared the date). Returns how many rows went. */
export function dropOrphanDispatchSchedules(db: DatabaseType): number {
  return db.prepare(
    "DELETE FROM work_item_dispatch_schedules WHERE NOT EXISTS (SELECT 1 FROM work_item_start_dates sd WHERE sd.work_item_id = work_item_dispatch_schedules.work_item_id)",
  ).run().changes;
}

type ChangeListener = () => void;
const changeListeners = new Set<ChangeListener>();

/** The firing ticker listens here, so an arm write or a moved start date is looked at at once rather than at its next pass. */
export function onDispatchScheduleChanged(listener: ChangeListener): () => void {
  changeListeners.add(listener);
  return () => { changeListeners.delete(listener); };
}

/** Tell the ticker the armed set changed. Deferred, so a write made inside a transaction is committed when the ticker looks. */
export function notifyDispatchScheduleChanged(): void {
  if (changeListeners.size === 0) return;
  setImmediate(() => { for (const listener of [...changeListeners]) listener(); });
}
