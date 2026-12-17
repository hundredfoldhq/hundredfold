import { initDb } from '../shared/db.js';
import { logger } from '../shared/logger.js';

/** The employee-months already warned about, so a capped employee is named once a month and not on every turn. */
const warnedUnpriced = new Set<string>();

/** A cap can only count spend that is known. Say so, or an employee on an unpriced model looks safely under it. */
function warnUnpricedTurns(employee: string, monthStart: string, unpricedTurns: number): void {
  const key = `${employee} ${monthStart}`;
  if (unpricedTurns <= 0 || warnedUnpriced.has(key)) return;
  warnedUnpriced.add(key);
  logger.warn(`Budget for employee "${employee}": ${unpricedTurns} turn(s) since ${monthStart} have no known cost and do not count towards the cap.`);
}

/** True when the employee has spent at or above their calendar-month cap.
 *  This is the only budget question any caller asks — block the turn or not.
 *  An unset or non-positive cap means uncapped.
 *
 *  Spend is what the usage ledger holds for turns run this month, whenever the chat that ran them began, and it stays
 *  when a chat is deleted. A session's `total_cost` is a running total with no dates, so it cannot answer this. */
export function isBudgetExhausted(employee: string, budgetConfig: Record<string, number> | undefined): boolean {
  const limit = budgetConfig?.[employee];
  if (!limit || limit <= 0) return false;

  const now = new Date();
  const monthStartMs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;

  const row = initDb().prepare(
    `SELECT COALESCE(SUM(cost), 0) AS spend, COALESCE(SUM(unpriced_turns), 0) AS unpricedTurns
     FROM turn_usage WHERE employee = ? AND at_ms >= ?`
  ).get(employee, monthStartMs) as { spend: number; unpricedTurns: number };

  warnUnpricedTurns(employee, monthStart, row.unpricedTurns);
  return row.spend >= limit;
}
