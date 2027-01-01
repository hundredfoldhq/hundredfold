import type { Database as DatabaseType } from "better-sqlite3";
import { isMemberIdentity } from "../../work-items/member-identity.js";

/**
 * A member's chats (call C95): the sessions held to the chat toolset for a board account. This is the one place that says which
 * sessions they are, so that what a member opens, what the owners are shown of them and what no owner may open all agree.
 *
 * It is read from the hold row alone, as the hold is: whose a chat is never depends on the person's standing today. An account
 * made an owner, disabled or removed still has the chats it had, and they are still nobody else's. The scheduler's runs, which hold
 * a toolset of their own, and the engine check's chats, whose person is not an account, are not chats of anyone.
 */

const CHAT_TOOLSET = "held-chat";

/** The person (`user:<id>`) a session is a chat of, or undefined when it is not a member's chat. */
export function chatPersonOf(db: DatabaseType, sessionId: string): string | undefined {
  const person = db.prepare("SELECT person FROM held_sessions WHERE session_id = ? AND toolset = ?").pluck().get(sessionId, CHAT_TOOLSET) as string | undefined;
  return isMemberIdentity(person) ? person : undefined;
}

/** Every account that has a chat, as the person slots their chats are held for. */
export function chatPersons(db: DatabaseType): string[] {
  return (db.prepare("SELECT DISTINCT person FROM held_sessions WHERE toolset = ?").pluck().all(CHAT_TOOLSET) as string[]).filter(isMemberIdentity);
}

/** The chats of these people, as session ids. */
export function chatSessionsOf(db: DatabaseType, persons: readonly string[]): string[] {
  if (persons.length === 0) return [];
  return db.prepare("SELECT session_id FROM held_sessions WHERE toolset = ? AND person IN (SELECT value FROM json_each(?))")
    .pluck().all(CHAT_TOOLSET, JSON.stringify(persons)) as string[];
}

export interface ChatListFilter {
  employee?: string;
  archived: boolean;
  limit: number;
  /** Chats after this one in the order they are listed in, for the next page: last used before this moment, or at it with a smaller id. */
  before?: string;
  beforeId?: string;
  /** Sessions to leave out: those the member may not open now. Left out here, so that a page is as full as it says. */
  except: readonly string[];
}

/**
 * A member's chats, the last used first: ids only, so that the caller decides what of each is shown. The scheduler's runs, which hold the
 * chat toolset's neighbour, are not here, and neither is a chat of no employee.
 */
export function listChatsOf(db: DatabaseType, person: string, filter: ChatListFilter): string[] {
  return db.prepare(`
    SELECT s.id FROM sessions s JOIN held_sessions h ON h.session_id = s.id
    WHERE h.person = ? AND h.toolset = ? AND s.employee IS NOT NULL
      AND (? IS NULL OR s.employee = ?)
      AND ((? = 1 AND s.archived_at IS NOT NULL) OR (? = 0 AND s.archived_at IS NULL))
      AND (? IS NULL OR s.last_activity < ? OR (s.last_activity = ? AND ? IS NOT NULL AND s.id < ?))
      AND NOT EXISTS (SELECT 1 FROM calendar_runs r WHERE r.session_id = s.id)
      AND s.id NOT IN (SELECT value FROM json_each(?))
    ORDER BY s.last_activity DESC, s.id DESC LIMIT ?
  `).pluck().all(
    person, CHAT_TOOLSET, filter.employee ?? null, filter.employee ?? null,
    filter.archived ? 1 : 0, filter.archived ? 1 : 0, filter.before ?? null, filter.before ?? null, filter.before ?? null, filter.beforeId ?? null, filter.beforeId ?? null, JSON.stringify(filter.except), filter.limit,
  ) as string[];
}
