import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../../accounts/users.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { HOLD_CHECK_PERSON, type HeldGrant, type HeldRecord, type HeldToolset } from "./held-sessions.js";
import { heldToolNames } from "./tools.js";

/**
 * Whose a session is decides whether it is held, and it is decided once, as the session is made (held-sessions.ts).
 *
 *   owner   an active owner account, or the operator: not held
 *   member  an active member account: held
 *   none    anybody else (a disabled or deleted account, a person who cannot be looked up): nothing of theirs is started
 */
export type Standing = "owner" | "member" | "none";

export function standingOf(db: DatabaseType, person: string): Standing {
  if (person === OPERATOR_ASSIGNEE) return "owner";
  if (person === HOLD_CHECK_PERSON) return "member";
  const userId = memberIdOf(person);
  if (userId === undefined) return "none";
  let user;
  try {
    user = getUserById(db, userId);
  } catch {
    return "none";
  }
  if (!user || user.status !== "active") return "none";
  return user.instanceRole === "owner" ? "owner" : "member";
}

/** What a session of this person is made as: free of the hold, held to this toolset, or not made at all. */
export type HoldDecision = { kind: "free" } | { kind: "held"; grant: HeldGrant } | { kind: "refuse"; reason: string };

export function holdDecision(db: DatabaseType, person: string, toolset: HeldToolset): HoldDecision {
  const standing = standingOf(db, person);
  if (standing === "owner") return { kind: "free" };
  if (standing === "member") return { kind: "held", grant: { person, toolset, tools: heldToolNames(toolset) } };
  return { kind: "refuse", reason: "its person has no active account" };
}

/**
 * A held session runs only while its person is what they were when it was made: a member. An owner made a member
 * has chats that stop, and a member made an owner has held chats that stop too; neither is ever let go.
 */
export function holdStillApplies(db: DatabaseType, hold: Pick<HeldRecord, "person" | "closedAt">): { ok: true } | { ok: false; reason: string } {
  if (hold.closedAt) return { ok: false, reason: "this chat was stopped" };
  const standing = standingOf(db, hold.person);
  if (standing === "member") return { ok: true };
  return { ok: false, reason: standing === "owner" ? "this chat was held and its person is now an owner; start a new chat" : "its person has no active account" };
}

/**
 * Whose a personal employee is, for a session made for it, whatever started that session (a message, a cron job, a
 * hook, a Todo). The app has no such employee yet: the route that makes one supplies the resolver.
 */
export type PersonalEmployeeResolver = (employee: string) => string | undefined;

let resolver: PersonalEmployeeResolver = () => undefined;

export function setPersonalEmployeeResolver(next: PersonalEmployeeResolver | undefined): void {
  resolver = next ?? (() => undefined);
}

export function personOfEmployee(employee: string | null | undefined): string | undefined {
  return employee ? resolver(employee) : undefined;
}

/**
 * What a session made for this employee is held as, whatever started it: the grant for a member's personal employee,
 * nothing for anyone else's, and a refusal (thrown) for a personal employee whose person is neither an active owner
 * nor an active member, or cannot be looked up: nothing of theirs is started.
 */
export function heldGrantForEmployee(db: DatabaseType, employee: string | null | undefined): HeldGrant | undefined {
  const person = personOfEmployee(employee);
  if (person === undefined) return undefined;
  const decision = holdDecision(db, person, "held-chat");
  if (decision.kind === "refuse") throw new Error(`${employee} is not started: ${decision.reason}`);
  return decision.kind === "held" ? decision.grant : undefined;
}
