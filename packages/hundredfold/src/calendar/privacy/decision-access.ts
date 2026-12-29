import type { Database as DatabaseType } from "better-sqlite3";
import type { DecisionRow } from "../../decisions/types.js";
import { getSession } from "../../sessions/registry.js";
import { getWorkItem } from "../../work-items/store.js";
import { personSlots, Visibility } from "./readable.js";
import { canReadSession } from "./session-access.js";

/**
 * Who may read a decision: its question, options and answer (FR-073). One asked on a Todo is part of the Todo, and one
 * asked in a chat part of the session that asked it, so each is read by whoever reads that.
 */

export type DecisionRef = Pick<DecisionRow, "workItemId" | "askerSessionId">;

export function canReadDecision(visibility: Visibility, decision: DecisionRef): boolean {
  if (decision.workItemId && getWorkItem(decision.workItemId)) return visibility.canReadTodo(decision.workItemId);
  return canReadSession(visibility, getSession(decision.askerSessionId) ?? { id: decision.askerSessionId });
}

/** What a session may see, read as it stands now. */
export function sessionVisibility(db: DatabaseType, sessionId: string): Visibility {
  return new Visibility(db, () => ({ kind: "session", sessionId, employee: getSession(sessionId)?.employee ?? null }));
}

/** Whether anybody who answers as the operator, with no account or as an instance owner, may see something. */
export function operatorMay(db: DatabaseType, see: (visibility: Visibility) => boolean): boolean {
  if (see(new Visibility(db, { kind: "person", slots: personSlots(db, undefined) }))) return true;
  const owners = db.prepare("SELECT id FROM users WHERE instance_role = 'owner' AND status = 'active'").pluck().all() as string[];
  return owners.some((id) => see(new Visibility(db, { kind: "person", slots: personSlots(db, id) })));
}
