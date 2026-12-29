import type { Database as DatabaseType } from "better-sqlite3";
import { isOwnEmployeeOf, personalEmployeeRowPerson } from "../calendar/privacy/personal-employees.js";
import { getHold } from "../sessions/held/held-sessions.js";
import { BEING_CHECKED } from "../sessions/held/version-gate.js";
import { getWorkItem } from "../work-items/store.js";
import { todoAccess } from "./member-access.js";
import { chatStopOf } from "../sessions/held/member-chat-stops.js";
import type { ChatStateWire } from "../shared/gateway-events.js";
import type { Session } from "../shared/types.js";

/**
 * What a member is told of one of their chats, by a route and by a socket frame alike (call C95): about the chat, and nothing of how it
 * runs. The parts that change while the chat is used are here, so that the two say the same thing.
 */

/** A path that names a place on this machine says nothing a member needs and tells them where things are kept. */
export const withoutPaths = (text: string): string => text.replace(/(?:\/[\w.@~+-]+){2,}/g, "…");

/**
 * A chat the engine check has not let answer yet: its turn was refused with the check's own words, which is the chat waiting, not the chat failing.
 * The session's row keeps the error (an owner reads it as it is); what a member is told of the chat does not.
 */
const waitsForCheck = (session: Session): boolean => session.status === "error" && session.lastError === BEING_CHECKED;

/** What a chat that ended in an error says of it, as words. */
const errorOf = (session: Session): Pick<ChatStateWire, "error"> =>
  session.status === "error" && session.lastError && !waitsForCheck(session) ? { error: withoutPaths(session.lastError).slice(0, 500) } : {};

/**
 * What a stored message says to a member. The words a refused turn leaves in the chat carry the "⛔ " the gateway puts before every refusal;
 * for a chat that only waits for the check they are an ordinary answer, and stay one after the check passes.
 */
export const wordsOfMessage = (role: string, content: string): string =>
  role === "assistant" && content === `⛔ ${BEING_CHECKED}` ? BEING_CHECKED : content;

/**
 * How the chat's employee stands with the member now: `own`, or `removed` when its row is gone (they removed it), or `unreadable` when the row is
 * still theirs but its file is gone, broken or elsewhere. Neither of the last two takes another message, but they are not the same thing to be told.
 */
export function chatEmployeeStanding(db: DatabaseType, session: Session): "own" | "removed" | "unreadable" {
  const hold = getHold(session.id);
  if (!session.employee || hold === undefined || isOwnEmployeeOf(db, session.employee, hold.person)) return "own";
  return personalEmployeeRowPerson(db, session.employee) === hold.person ? "unreadable" : "removed";
}

/** The changing part of a chat: its status, when it was last used, whether it is put away, who ended it, and whether it is closed for good. */
export function chatState(db: DatabaseType, session: Session): ChatStateWire {
  const stop = chatStopOf(db, session.id);
  return {
    title: session.title ?? null,
    status: waitsForCheck(session) ? "idle" : session.status,
    lastActivity: session.lastActivity,
    archived: !!session.archivedAt,
    // "you", or "owner" when an owner ended it: they are never told which owner.
    stopped: stop ? { by: stop.by === "owner" ? "owner" : "you", reason: stop.reason, at: stop.at } : null,
    // Closed for good: the hold failed, or its employee was removed or can no longer be read. None of them takes another message (`ownChatToWriteIn` judges the same).
    closed: getHold(session.id)?.closedAt != null || chatEmployeeStanding(db, session) !== "own",
    ...errorOf(session),
  };
}

/**
 * What a session of the member's employee is: a chat, or the work on a Todo, which the employee does under the same hold. A chat says
 * `chat`; the work says `todo-work` and the Todo's id, and its title only where the member may read the Todo.
 */
export function chatKind(db: DatabaseType, userId: string, session: Session): Record<string, unknown> {
  if (!session.workItemId) return { kind: "chat" };
  const item = getWorkItem(session.workItemId);
  const mayRead = item !== undefined && todoAccess(db, userId, item) !== undefined;
  return { kind: "todo-work", todo: { id: session.workItemId, title: mayRead ? item.title : null } };
}
