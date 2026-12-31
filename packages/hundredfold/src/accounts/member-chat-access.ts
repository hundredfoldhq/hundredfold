import type { Database as DatabaseType } from "better-sqlite3";
import { runAndNotes } from "../calendar/privacy/marks.js";
import { isOwnEmployeeOf } from "../calendar/privacy/personal-employees.js";
import { personSlots, type Reader } from "../calendar/privacy/readable.js";
import { mayReadMarked } from "../notes/human/access.js";
import { getHold } from "../sessions/held/held-sessions.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import type { Session } from "../shared/types.js";
import { memberIdentity } from "../work-items/member-identity.js";
import type { MemberPrincipal } from "./runtime.js";

/**
 * What a board member may do with a chat (call C95). One chat is theirs to open, write in, stop and archive: a chat with one of their
 * own employees that was held from the start, and nothing else. Every other session (a company employee's, an owner's, another member's,
 * a scheduler run's, a chat that was never held, and one that does not exist) is the same answer to them: not there. So is a chat of
 * theirs marked with a note they may no longer read (specs/025-notes-canvas, FR-032).
 */

/** Whether a member may send messages to a session. */
export type MemberMessagePredicate = (principal: MemberPrincipal, sessionId: string) => boolean;

/** Every condition is read whatever the earlier ones said, so that a session that is not theirs costs what one that is theirs costs. */
function lookUp(db: DatabaseType, userId: string, sessionId: string): { chat: Session | undefined; notes: string[] } {
  const person = memberIdentity(userId);
  const hold = getHold(sessionId);
  const session = getSession(sessionId);
  const theirs = hold !== undefined && hold.person === person && hold.toolset === "held-chat";
  const { run, notes } = runAndNotes(db, sessionId);
  const hasEmployee = session !== undefined && !!session.employee;
  return { chat: theirs && !run && hasEmployee ? session : undefined, notes };
}

/** The held chat of this member that this session is, whatever it has read: for what the gateway does to it by itself, never to show it. */
export function heldChatOf(db: DatabaseType, userId: string, sessionId: string): Session | undefined {
  return lookUp(db, userId, sessionId).chat;
}

function readsNotes(db: DatabaseType, userId: string, notes: readonly string[]): boolean {
  if (notes.length === 0) return true;
  const reader: Reader = { kind: "person", slots: personSlots(db, userId) };
  return notes.every((note) => mayReadMarked(db, reader, note));
}

/**
 * The chat of this member that this session is and that they may open, or undefined for any other session. A made-up id costs
 * what a real one costs.
 */
export function ownChatOf(db: DatabaseType, userId: string, sessionId: string): Session | undefined {
  const { chat, notes } = lookUp(db, userId, sessionId);
  const readable = readsNotes(db, userId, notes);
  return readable ? chat : undefined;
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
