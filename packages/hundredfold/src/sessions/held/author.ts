import { memberIdOf } from "../../work-items/member-identity.js";
import { getHold } from "./held-sessions.js";

/**
 * Whose a held session's words and changes are. A board member's employee writes as the employee, for its person, and
 * wherever the gateway decides whether a write wakes somebody, starts something or sets off a hook, it counts as the member's
 * (call C93): the member's own writes wake nobody, start nothing and fire no hook, so nor do these.
 */

/**
 * The user id of the board member this session is held for, or undefined when it is not a held session. It is read from the hold
 * row and the person on it, never from the person's standing today: a held session's writes are its member's for good, so a
 * change it made while the member was one still counts as theirs when the member is disabled, removed or made an owner.
 */
export function heldMemberIdOf(sessionId: string | null | undefined): string | undefined {
  if (!sessionId) return undefined;
  const hold = getHold(sessionId);
  return hold ? memberIdOf(hold.person) : undefined;
}

/** Whether a session is held for a person at all, whoever they are now: its writes are never an owner's or the company's. */
export function isHeldWriter(sessionId: string | null | undefined): boolean {
  return !!sessionId && getHold(sessionId) !== undefined;
}

/** What a Todo made by a held session carries in its `source_ref` (`user:<id>:held-<session id>-<nonce>`, work-items/member-identity.ts). */
const HELD_SOURCE_REF = /^user:[^:]+:held-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-/;

/** The held session that made a Todo, read from its `source_ref`, or undefined: the made-by of a Todo, whoever its member is now. */
export function heldSessionOfRef(sourceRef: string | null | undefined): string | undefined {
  const id = sourceRef ? HELD_SOURCE_REF.exec(sourceRef)?.[1] : undefined;
  return id !== undefined && getHold(id) !== undefined ? id : undefined;
}
