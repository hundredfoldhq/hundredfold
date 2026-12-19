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

/** How the calendar names an employee in who made a change. */
const EMPLOYEE_ACTOR = "employee:";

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
 * Who made each calendar change, when a board member's employee did: the words a Todo's events use (call C93), by the actor as the
 * change stores it (`employee:<slug>`). Whose the employee is comes from the sessions held as it, which are kept when it is
 * removed, and its name is never given to another, so the words are the same afterwards. An actor with no such session has no
 * entry: the member's own, a placer's, and every other employee's.
 */
export function heldChangeLabels(db: DatabaseType, actors: readonly string[]): Map<string, string> {
  const labels = new Map<string, string>();
  const session = db.prepare("SELECT s.session_id FROM personal_employee_sessions s JOIN held_sessions h ON h.session_id = s.session_id WHERE s.employee = ? LIMIT 1").pluck();
  for (const actor of new Set(actors)) {
    if (!actor.startsWith(EMPLOYEE_ACTOR)) continue;
    const label = heldAuthorLabel(db, session.get(actor.slice(EMPLOYEE_ACTOR.length)) as string | undefined);
    if (label) labels.set(actor, label);
  }
  return labels;
}
