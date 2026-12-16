import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Whether the operator's account has been confirmed, and so what `@operator` stands for (spec 013, calls C78 and C79).
 *
 * Until the choice is confirmed every owner account stands for the operator, as it always has. Once it is, `@operator`
 * is the chosen account alone, and an owner who is not it is a person like any other for what is personal, and an
 * owner for everything about the company. This is the one place that says which of the two it is, so it only reads:
 * `operator-account.ts` writes the row and keeps the rest of the setting. It imports nothing from the accounts or the
 * calendar: `todo-schedule.ts` builds a query from it when it loads, and a cycle through here leaves that query empty.
 *
 * A choice that lapses (its account was demoted, disabled or deleted) stays confirmed and stays closed: nobody holds
 * `@operator` but the gateway's own token, until that token chooses again.
 */

/**
 * The slot of the chosen account, as SQL, when that account is still an active owner and null otherwise: an account
 * that was demoted or disabled stops being the operator's without anyone unsetting it. `todo-schedule.ts` compares a
 * Todo's calendar with it, in the same query that finds the calendar.
 */
export const OPERATOR_SLOT_SQL = `(SELECT 'user:' || a.user_id FROM calendar_operator_account a JOIN users u ON u.id = a.user_id
  WHERE a.id = 1 AND u.status = 'active' AND u.instance_role = 'owner')`;

export type OperatorMode =
  /** Not confirmed (never chosen, unset on purpose, chosen by the gateway or before this existed): every owner is the operator. */
  | { closed: false }
  /**
   * Confirmed. `account` is the chosen one while it is still an active owner, and null once it lapsed; `chosen` is the
   * account that was chosen either way (null only when the setting could not be read), because a lapsed account is still
   * the operator's until the gateway's token chooses again, and nobody else may touch it.
   */
  | { closed: true; account: string | null; chosen: string | null; confirmedAt: string };

const tableMissing = (error: unknown): boolean => error instanceof Error && /no such table/i.test(error.message);

/**
 * What the setting says now. A database this cannot read answers closed, with nobody, so a failure shuts the
 * personal things and never opens them (a database with no such table has nothing to close).
 */
export function operatorMode(db: DatabaseType): OperatorMode {
  try {
    const row = db.prepare("SELECT user_id AS userId, confirmed_at AS confirmedAt FROM calendar_operator_account WHERE id = 1")
      .get() as { userId: string | null; confirmedAt: string | null } | undefined;
    if (!row || row.userId === null || row.confirmedAt === null) return { closed: false };
    const slot = db.prepare(`SELECT ${OPERATOR_SLOT_SQL}`).pluck().get() as string | null;
    return { closed: true, account: slot ? row.userId : null, chosen: row.userId, confirmedAt: row.confirmedAt };
  } catch (error) {
    if (tableMissing(error)) return { closed: false };
    return { closed: true, account: null, chosen: null, confirmedAt: new Date(0).toISOString() };
  }
}

/**
 * Like {@link accountStandsForOperator}, but for the role alone: a calendar or a board belongs to the operator whether or
 * not its account is switched on at the moment (hooks are still told of it as the operator's).
 */
export function ownerRoleStandsForOperator(db: DatabaseType, userId: string): boolean {
  if (db.prepare("SELECT 1 FROM users WHERE id = ? AND instance_role = 'owner'").get(userId) === undefined) return false;
  const mode = operatorMode(db);
  return !mode.closed || mode.account === userId;
}

/** Whether the account has the owner role and is active: what it takes to run the company, whoever is the operator. */
export function isActiveOwner(db: DatabaseType, userId: string): boolean {
  return db.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active' AND instance_role = 'owner'").get(userId) !== undefined;
}

/**
 * Whether this account stands for `@operator`: an active owner, and either nothing is confirmed or it is the account
 * that was. The calendar's alias asks something else (which account is chosen), so it works without a confirmation.
 */
export function accountStandsForOperator(db: DatabaseType, userId: string): boolean {
  if (!isActiveOwner(db, userId)) return false;
  const mode = operatorMode(db);
  return !mode.closed || mode.account === userId;
}

/**
 * Whether somebody still has to decide who the operator is before another owner account may exist: an owner is there, and
 * nothing is confirmed, nor chosen to be shared (a row with no account).
 */
export function operatorDecisionPending(db: DatabaseType): boolean {
  if (operatorMode(db).closed) return false;
  try {
    const owners = db.prepare("SELECT COUNT(*) FROM users WHERE status = 'active' AND instance_role = 'owner'").pluck().get() as number;
    const sharing = db.prepare("SELECT 1 FROM calendar_operator_account WHERE id = 1 AND user_id IS NULL").get() !== undefined;
    return owners > 0 && !sharing;
  } catch (error) {
    if (tableMissing(error)) return false;
    throw error;
  }
}
