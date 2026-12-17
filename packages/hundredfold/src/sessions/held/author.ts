import type { Database as DatabaseType } from "better-sqlite3";
import { memberIdOf } from "../../work-items/member-identity.js";
import { getHold } from "./held-sessions.js";
import { standingOf } from "./standing.js";

/**
 * Whose a held session's words and changes are. A board member's employee writes as the employee, for its person, and
 * wherever the gateway decides whether a write wakes somebody, starts something or sets off a hook, it counts as the member's
 * (call C93): the member's own writes wake nobody, start nothing and fire no hook, so nor do these.
 */

/**
 * The user id of the board member this session is held for, or undefined: a session that is not held, one held for the
 * check's own person, and one whose person is an owner (a held session is never let go, but a person made an owner is not a member).
 */
export function heldMemberIdOf(db: DatabaseType, sessionId: string | null | undefined): string | undefined {
  if (!sessionId) return undefined;
  const hold = getHold(sessionId);
  if (!hold) return undefined;
  const id = memberIdOf(hold.person);
  return id !== undefined && standingOf(db, hold.person) === "member" ? id : undefined;
}

/** Whether a session is held for a person at all, whoever they are now: its writes are never an owner's or the company's. */
export function isHeldWriter(sessionId: string | null | undefined): boolean {
  return !!sessionId && getHold(sessionId) !== undefined;
}
