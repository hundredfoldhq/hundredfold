import type { Database as DatabaseType } from "better-sqlite3";
import { heldSessionOfRef } from "../../sessions/held/author.js";
import { getHold } from "../../sessions/held/held-sessions.js";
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

/** Who did an event, when a held session did (its edit of a Todo records the session in its detail). */
export function heldEventLabel(db: DatabaseType, event: { detail?: Record<string, unknown> | null }): string | undefined {
  const session = event.detail?.actorSessionId;
  return typeof session === "string" ? heldAuthorLabel(db, session) : undefined;
}
