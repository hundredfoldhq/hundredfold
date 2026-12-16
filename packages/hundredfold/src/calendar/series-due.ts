import type { Database as DatabaseType } from "better-sqlite3";
import { localDate } from "./time.js";

/**
 * The end of a repeat's period is the due date each occurrence is made with, so that the Todo says when its period is
 * over. It is not a deadline somebody set (call C66): the calendar lists no deadline for it, and the Todo and its blocks
 * do not say "soft, on track" for it. A due date a person has changed on the Todo is theirs, and is a deadline like any.
 */

/** A whole day as a Todo's dates keep it (precision.ts). */
const wholeDay = (date: string): string => `${date}T00:00:00.000Z`;

interface Row { todoId: string; periodEnd: string; dueAt: string | null; dateOnly: number }

/**
 * Which of these Todos are occurrences still holding the due date they were made with. It is that when the due date is
 * the whole of the last day of the period the occurrence was made for, as a date and no time.
 */
export function periodEndDues(db: DatabaseType, todoIds: readonly string[], zone: string): Set<string> {
  if (todoIds.length === 0) return new Set();
  const rows = db.prepare(
    `SELECT o.todo_id AS todoId, o.due_at AS periodEnd, w.due_at AS dueAt,
            EXISTS (SELECT 1 FROM todo_time_precision p WHERE p.todo_id = w.id AND p.field = 'due') AS dateOnly
       FROM calendar_occurrences o JOIN work_items w ON w.id = o.todo_id
      WHERE o.todo_id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(todoIds)) as Row[];
  // The period's end is the first moment of the next one: its last day is the one before.
  return new Set(rows.filter((row) =>
    row.dateOnly === 1 && row.dueAt === wholeDay(localDate(Date.parse(row.periodEnd) - 1, zone))).map((row) => row.todoId));
}

/** The same for one Todo. */
export const hasPeriodEndDue = (db: DatabaseType, todoId: string, zone: string): boolean => periodEndDues(db, [todoId], zone).has(todoId);
