import type { Database as DatabaseType } from "better-sqlite3";
import { personalEmployeeRowPerson, removedMemberEmployee } from "../../calendar/privacy/personal-employees.js";
import { heldSessionOfRef } from "../../sessions/held/author.js";
import { getHold } from "../../sessions/held/held-sessions.js";
import { getComment } from "../../work-items/comments.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { orgRegistry } from "../org-registry.js";
import { labelName, REMOVED_EMPLOYEE, UNREADABLE_EMPLOYEE_NAME } from "../own-employee-words.js";

/**
 * A board member's employee writes as the employee, for its person (call C93). It is stored as the member's write, which every
 * reader that does not know of held sessions treats as a member's (wakes nobody, starts nothing, fires no hook), and the
 * session that wrote it is kept beside it. How it is shown comes from that session: "Sam's planner (for Sam, a board member)".
 */

/** How the calendar names an employee in who made a change. */
const EMPLOYEE_ACTOR = "employee:";

/**
 * The name in the label: the display name in the employee's file as it is now. With the file gone there is no such name, and its file name is
 * not one, so it reads as a chat with it does: removed, or no longer readable while its person still has it.
 */
function nameInLabel(db: DatabaseType, employee: string): string {
  const has = personalEmployeeRowPerson(db, employee) !== undefined;
  if (!has && removedMemberEmployee(db, employee)) return REMOVED_EMPLOYEE;
  const file = orgRegistry().get(employee);
  if (file) return labelName(file.displayName, employee);
  return has ? UNREADABLE_EMPLOYEE_NAME : REMOVED_EMPLOYEE;
}

/** What the author of a write by a held session is shown as, or undefined when the session is not a held one's. */
export function heldAuthorLabel(db: DatabaseType, sessionId: string | null | undefined): string | undefined {
  if (!sessionId) return undefined;
  const hold = getHold(sessionId);
  const userId = hold ? memberIdOf(hold.person) : undefined;
  if (!hold || userId === undefined) return undefined;
  const employee = db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined;
  const person = db.prepare("SELECT display_name FROM users WHERE id = ?").pluck().get(userId) as string | undefined;
  return `${employee ? nameInLabel(db, employee) : "An assistant"} (for ${person ?? "a former member"}, a board member)`;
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
 * Who made each calendar change, when a board member's employee did: the words a Todo's events use (call C93), by the change's id. A change
 * stores the employee and not its session, so whose it was is read from the employee's newest session when it was made: these records are kept
 * when the employee is removed, and its name is never given to another. With that session held, it is the member's employee. With it not held
 * (the employee of somebody who was made an owner since, or was not a member yet) there is no entry, nor for the member's own change, a
 * placer's, or any other employee's.
 */
export function heldChangeLabels(db: DatabaseType, changes: ReadonlyArray<{ id: string; actor: string; at: string }>): Map<string, string> {
  const labels = new Map<string, string>();
  const session = db.prepare("SELECT session_id FROM personal_employee_sessions WHERE employee = ? AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 1").pluck();
  for (const { id, actor, at } of changes) {
    if (!actor.startsWith(EMPLOYEE_ACTOR)) continue;
    const label = heldAuthorLabel(db, session.get(actor.slice(EMPLOYEE_ACTOR.length), at) as string | undefined);
    if (label) labels.set(id, label);
  }
  return labels;
}
