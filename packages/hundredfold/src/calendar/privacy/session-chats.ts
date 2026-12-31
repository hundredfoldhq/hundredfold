import type { Database as DatabaseType } from "better-sqlite3";

/**
 * The chat apps' messages behind a session (specs/017-memory-stores, "chat apps"). Beside who is behind a session
 * (`session-people.ts`) the gateway keeps which chats are: `chat:shared` for a group, a channel or a chat it cannot tell,
 * and `chat:<connector id>:<sender id>` for a one-to-one chat. They travel with the people, in the same `Behind` lists,
 * and are kept in a table of their own: no chat token is ever written to `session_people`, whose tokens an older release
 * checks at start. Whether a chat is the operator's own is asked when it matters (`chat-access.ts`), never stored.
 *
 * Rows are only added. A session that came from a chat app and has no row counts as shared.
 */

const CHAT_PREFIX = "chat:";
export const SHARED_CHAT = `${CHAT_PREFIX}shared`;

/** The session sources that are chat apps. */
const CHAT_SOURCES: ReadonlySet<string> = new Set(["slack", "discord", "telegram", "whatsapp"]);

export const isChatToken = (token: string): boolean => token.startsWith(CHAT_PREFIX);

/** The token for a message: its sender's one-to-one chat when the connector says it is one, else shared. */
export function chatToken(connector: string, directSender: string | undefined): string {
  return directSender ? `${CHAT_PREFIX}${connector}:${directSender}` : SHARED_CHAT;
}

/** The connector and sender of a one-to-one chat's token; undefined for a shared one. A connector's id holds no colon. */
export function directChatOf(token: string): { connector: string; sender: string } | undefined {
  const rest = token.slice(CHAT_PREFIX.length);
  const at = rest.indexOf(":");
  return isChatToken(token) && at > 0 ? { connector: rest.slice(0, at), sender: rest.slice(at + 1) } : undefined;
}

const rowsOf = (db: DatabaseType, sessionId: string): string[] =>
  db.prepare("SELECT chat FROM session_chats WHERE session_id = ? ORDER BY added_at, chat").pluck().all(sessionId) as string[];

const fromChatApp = (db: DatabaseType, sessionId: string): boolean =>
  CHAT_SOURCES.has(db.prepare("SELECT source FROM sessions WHERE id = ?").pluck().get(sessionId) as string);

/** Every chat behind the session. One from a chat app with no row is `chat:shared`: what wrote in it was not kept. */
export function chatsOf(db: DatabaseType, sessionId: string): string[] {
  const rows = rowsOf(db, sessionId);
  return rows.length === 0 && fromChatApp(db, sessionId) ? [SHARED_CHAT] : rows;
}

/**
 * Start or extend the list with the chat tokens among `behind`; the rest of it is people, and is not written here. A chat
 * a session is made with is added `at` the time it was made, which tells it from one added since.
 */
export function startChats(db: DatabaseType, sessionId: string, behind: readonly string[], at = new Date().toISOString()): void {
  const add = db.prepare("INSERT OR IGNORE INTO session_chats (session_id, chat, added_at) VALUES (?, ?, ?)");
  for (const chat of behind) if (isChatToken(chat)) add.run(sessionId, chat, at);
}

/**
 * Add the chats among `behind` behind a session that already exists. One from a chat app with no row stays shared: the
 * first write must not turn "not kept" into "only that chat".
 */
export function addChats(db: DatabaseType, sessionId: string, behind: readonly string[]): void {
  const unrecorded = rowsOf(db, sessionId).length === 0 && fromChatApp(db, sessionId);
  startChats(db, sessionId, unrecorded ? [...behind, SHARED_CHAT] : behind);
}
