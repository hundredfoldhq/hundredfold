import type { Database as DatabaseType } from "better-sqlite3";

/**
 * `todo_time_precision`: which of a Todo's dates name a whole day rather than a time. The instant stays where
 * it was (`work_items.due_at`, `work_item_start_dates`); a row only says how to read it. A date-only value's day
 * is the UTC date of that instant, so it is the same day in every zone.
 */

export type DateField = "due" | "start";

export interface DateOnlyFlags { due: boolean; start: boolean }

/** A write that names dates: each date it names resets that date's flag. */
export interface DatedWrite {
  dueAt?: string | null;
  startAt?: string | null;
  dueDateOnly?: boolean;
  startDateOnly?: boolean;
}

export function readDateOnly(db: DatabaseType, todoId: string): DateOnlyFlags {
  const fields = db.prepare("SELECT field FROM todo_time_precision WHERE todo_id = ?").pluck().all(todoId) as DateField[];
  return { due: fields.includes("due"), start: fields.includes("start") };
}

export function writeDateOnly(db: DatabaseType, todoId: string, field: DateField, dateOnly: boolean): void {
  if (!dateOnly) {
    db.prepare("DELETE FROM todo_time_precision WHERE todo_id = ? AND field = ?").run(todoId, field);
    return;
  }
  db.prepare("INSERT OR IGNORE INTO todo_time_precision (todo_id, field, date_only) VALUES (?, ?, 1)").run(todoId, field);
}

/** The flags a write leaves on the dates it names. */
function flagsOf(write: DatedWrite): Array<[DateField, boolean]> {
  const flags: Array<[DateField, boolean]> = [];
  if (write.dueAt !== undefined) flags.push(["due", write.dueAt !== null && write.dueDateOnly === true]);
  if (write.startAt !== undefined) flags.push(["start", write.startAt !== null && write.startDateOnly === true]);
  return flags;
}

/** Whether a write would change a flag, though it may leave the instant as it is. */
export function dateOnlyChanges(db: DatabaseType, todoId: string, write: DatedWrite): boolean {
  const stored = readDateOnly(db, todoId);
  return flagsOf(write).some(([field, dateOnly]) => stored[field] !== dateOnly);
}

export function applyDateOnly(db: DatabaseType, todoId: string, write: DatedWrite): void {
  for (const [field, dateOnly] of flagsOf(write)) writeDateOnly(db, todoId, field, dateOnly);
}
