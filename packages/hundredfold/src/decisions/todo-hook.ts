import type { Database as DatabaseType } from "better-sqlite3";
import { decisionsTableExists, markReopened, markWithdrawn, openDecisionOfTodo } from "./store.js";
import type { DecisionRow, DecisionWithdrawReason } from "./types.js";

/**
 * The one place a Todo's status write reaches the decisions table. A Todo leaving `blocked` any way
 * but the decision's own answer or withdrawal (the operator moving it, a close, the agent moving it
 * itself) ends the wait the decision stood for, so the decision is withdrawn in the same
 * transaction. It writes only the row; putting the resolved card into the asker's chat is the
 * caller's to do once that transaction has committed.
 *
 * Kept free of `service.ts` so `transitions.ts`, which the service itself moves Todos through,
 * can import it without a cycle.
 */
export function withdrawOpenDecisionOfTodo(
  db: DatabaseType,
  workItemId: string,
  reason: Exclude<DecisionWithdrawReason, "asker">,
  at: string,
): DecisionRow | undefined {
  // An install that never asked a decision has no table, and a Todo move must not be what creates it.
  if (!decisionsTableExists(db)) return undefined;
  const open = openDecisionOfTodo(db, workItemId);
  if (!open || !markWithdrawn(db, open.id, reason, at)) return undefined;
  return { ...open, state: "withdrawn", withdrawnReason: reason, withdrawnAt: at, version: open.version + 1 };
}

/** The way back: the close that withdrew this decision was undone, so the Todo waits on it again. */
export function reopenDecisionOfTodo(db: DatabaseType, decisionId: string): DecisionRow | undefined {
  return decisionsTableExists(db) ? markReopened(db, decisionId) : undefined;
}
