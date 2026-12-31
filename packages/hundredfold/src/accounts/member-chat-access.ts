import type { Database as DatabaseType } from "better-sqlite3";
import { sessionsCarrying } from "../calendar/privacy/detect.js";
import { isOwnEmployeeOf } from "../calendar/privacy/personal-employees.js";
import { personSlots, Visibility } from "../calendar/privacy/readable.js";
import { runOwner } from "../calendar/privacy/run-sessions.js";
import { memberReadsCarried } from "../calendar/privacy/session-access.js";
import { getHold } from "../sessions/held/held-sessions.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import type { Session } from "../shared/types.js";
import { memberIdentity } from "../work-items/member-identity.js";
import type { MemberPrincipal } from "./runtime.js";

/**
 * What a board member may do with a chat (call C95). One chat is theirs to open, write in, stop and archive: a chat with one of their
 * own employees that was held from the start, while they are on every private board it carries, and nothing else. Every other session
 * (a company employee's, an owner's, another member's, a scheduler run's, a chat that was never held, one of theirs that carries a
 * board they are off, and one that does not exist) is the same answer to them: not there.
 */

/** Whether a member may send messages to a session. */
export type MemberMessagePredicate = (principal: MemberPrincipal, sessionId: string) => boolean;

/**
 * The chat of this member that this session is, whether or not they may open it now. For what is done to a chat of theirs (ending it
 * with its employee) and never for what they are told of it, which asks `ownChatOf`.
 */
export function chatHeldFor(db: DatabaseType, userId: string, sessionId: string): Session | undefined {
  const person = memberIdentity(userId);
  const hold = getHold(sessionId);
  const session = getSession(sessionId);
  const theirs = hold !== undefined && hold.person === person && hold.toolset === "held-chat";
  const isRun = runOwner(db, sessionId) !== undefined;
  const hasEmployee = session !== undefined && !!session.employee;
  return theirs && !isRun && hasEmployee ? session : undefined;
}

/**
 * The chat of this member that this session is and that they may open now, or undefined for any other session. Every condition is read
 * whatever the earlier ones said, so a session that is not theirs costs what one that is theirs costs, and a made-up id the same as a
 * real one.
 */
export function ownChatOf(db: DatabaseType, userId: string, sessionId: string): Session | undefined {
  const held = chatHeldFor(db, userId, sessionId);
  const reads = memberReadsCarried(db, userId, getSession(sessionId) ?? { id: sessionId });
  return reads ? held : undefined;
}

/** The sessions that carry a private board this member is off: their lists leave out the chats among them. */
export function chatsClosedTo(db: DatabaseType, userId: string): string[] {
  return sessionsCarrying(db, new Visibility(db, () => ({ kind: "person", slots: personSlots(db, userId) })).hiddenBoards());
}

/** Whether a chat of this member carries this board, whoever is on the board now. */
export function hasChatCarrying(db: DatabaseType, userId: string, department: string): boolean {
  return sessionsCarrying(db, [department]).some((sessionId) => chatHeldFor(db, userId, sessionId) !== undefined);
}

/** A chat of this member that takes a message now: still held (not closed by a failed check), and with one of their own employees. */
export function ownChatToWriteIn(db: DatabaseType, userId: string, sessionId: string): Session | undefined {
  const session = ownChatOf(db, userId, sessionId);
  const open = getHold(sessionId)?.closedAt === null;
  const stillTheirs = session !== undefined && isOwnEmployeeOf(db, session.employee, memberIdentity(userId));
  return session !== undefined && open && stillTheirs ? session : undefined;
}

/**
 * "May this member message this session": yes for the member's own chats that were held from the start, and no for everything else.
 * Voice, a `~` tag and any other way of sending something to a session ask their own questions below, and answer no.
 */
export const memberMaySendMessages: MemberMessagePredicate = (principal, sessionId) =>
  ownChatToWriteIn(initDb(), principal.userId, sessionId) !== undefined;

/**
 * Voice runs on a provider and a key of its own, outside the limit the owners set, so no member has it, for their own chats either.
 * The upgrade and the sweep that closes a voice socket both ask this.
 */
export const memberMayUseVoice: MemberMessagePredicate = () => false;

/**
 * A `~` tag in a comment delivers the comment to a session as a message. A member's comment is stored as one that comment routing skips, so
 * nothing would be delivered and the tag would look as if it had been; none passes, whichever session it names.
 */
export const memberMayTagSession: MemberMessagePredicate = () => false;
