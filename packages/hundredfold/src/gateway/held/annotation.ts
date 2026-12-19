import type { Database as DatabaseType } from "better-sqlite3";
import { heldSessionOfRef } from "../../sessions/held/author.js";
import { getHold } from "../../sessions/held/held-sessions.js";
import { getComment } from "../../work-items/comments.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { orgRegistry } from "../org-registry.js";
import { labelName } from "../own-employee-words.js";

/**
 * A board member's employee writes as the employee, for its person (call C93). It is stored as the member's write, which every
 * reader that does not know of held sessions treats as a member's (wakes nobody, starts nothing, fires no hook), and the
 * session that wrote it is kept beside it. How it is shown comes from that session: "Sam's planner (for Sam, a board member)".
 */

/** What the author of a write by a held session is shown as, or undefined when the session is not a held one's. */
export function heldAuthorLabel(db: DatabaseType, sessionId: string | null | undefined): string | undefined {
  if (!sessionId) return undefined;
  const hold = getHold(sessionId);
  const userId = hold ? memberIdOf(hold.person) : undefined;
  if (!hold || userId === undefined) return undefined;
  const employee = db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined;
  const person = db.prepare("SELECT display_name FROM users WHERE id = ?").pluck().get(userId) as string | undefined;
  return `${employee ? labelName(orgRegistry().get(employee)?.displayName, employee) : "An assistant"} (for ${person ?? "a former member"}, a board member)`;
}

/** Who made a Todo, when a held session did: the label its creator is shown under, beside the member's own name. */
export function heldCreatorLabel(db: DatabaseType, item: { sourceRef?: string | null }): string | undefined {
  return heldAuthorLabel(db, heldSessionOfRef(item.sourceRef));
}

/**
 * Who did an event, when a held session did. Every event a held session causes records the session in its detail (`actorSession()`,
 * work-items/origin.ts), except a comment's: that is read from the comment the event names, which keeps its own session, and
 * only for `comment_added`, since a later edit or deletion of it may be the member's own hand.
 */
export function heldEventLabel(db: DatabaseType, event: { kind?: string; detail?: Record<string, unknown> | null }): string | undefined {
  if (event.kind === "comment_added") {
    const id = event.detail?.commentId;
    return typeof id === "string" ? heldAuthorLabel(db, getComment(id)?.sessionId) : undefined;
  }
  const session = event.detail?.actorSessionId;
  return typeof session === "string" ? heldAuthorLabel(db, session) : undefined;
}

/**
 * Who made each calendar change, when a held session did: the words a Todo's events use (call C93), by change id. A change by a
 * board member's employee is stored under the employee's slug with its session beside it (`calendar_change_sessions`), so the
 * words are still the employee's and the member's after the employee is removed. A change with no such session has no entry:
 * the member's own, a placer's, and every other employee's.
 */
export function heldChangeLabels(db: DatabaseType, changeIds: readonly string[]): Map<string, string> {
  const labels = new Map<string, string>();
  if (changeIds.length === 0) return labels;
  const rows = db.prepare(
    "SELECT change_id AS id, session_id AS session FROM calendar_change_sessions WHERE change_id IN (SELECT value FROM json_each(?))",
  ).all(JSON.stringify(changeIds)) as Array<{ id: string; session: string }>;
  for (const { id, session } of rows) {
    const label = heldAuthorLabel(db, session);
    if (label) labels.set(id, label);
  }
  return labels;
}
