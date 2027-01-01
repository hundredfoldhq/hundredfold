import { boardsHeldBack } from "../../calendar/privacy/marks.js";
import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";
import type { MessageSender } from "../../shared/types.js";

/** One bot's side of one chat, which is what a message id is unique within. */
export interface BotChat {
  connector: string;
  /** The platform's own id for the bot. */
  bot: string;
  channel: string;
}

/** How many messages of one chat are remembered. A reply to an older one is routed as if no employee had sent it. */
export const REMEMBERED_PER_CHAT = 1_000;

/** What is kept of a message an employee sent. */
export interface SentMessage {
  employee: string;
  /** Whether it was headed with their name. */
  labelled: boolean;
  /** The private boards it carries content of. Null: they could not be read, which is never taken for none. */
  boards: string[] | null;
}

/** The private boards a message sent now carries, by what its session hands on with whatever it sends. Never throws. */
export function boardsSentWith({ session }: MessageSender): string[] | null {
  if (session === null) return [];
  try {
    return boardsHeldBack(initDb(), session);
  } catch (err) {
    logger.warn(`Could not read which private boards a message of session ${session} carries: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

/** Never throws: the message has already landed, and failing its send now would have it sent twice. */
export function recordSender(chat: BotChat, messageId: string, { employee, labelled, boards }: SentMessage): void {
  const { connector, bot, channel } = chat;
  try {
    const db = initDb();
    db.prepare(
      `INSERT OR REPLACE INTO connector_sent_messages (connector, bot, channel, message_id, employee, labelled, boards, sent_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(connector, bot, channel, messageId, employee, labelled ? 1 : 0, boards && JSON.stringify(boards), new Date().toISOString());
    // A replaced or new row takes the highest rowid, so rowid order is the order of sending.
    db.prepare(
      `DELETE FROM connector_sent_messages WHERE rowid IN (
         SELECT rowid FROM connector_sent_messages WHERE connector = ? AND bot = ? AND channel = ?
         ORDER BY rowid DESC LIMIT -1 OFFSET ?)`,
    ).run(connector, bot, channel, REMEMBERED_PER_CHAT);
  } catch (err) {
    logger.warn(`[${connector}] Could not record who sent message ${messageId}: ${err instanceof Error ? err.message : err}`);
  }
}

function readBoards(stored: string | null): string[] | null {
  try {
    const boards: unknown = JSON.parse(stored ?? "null");
    return Array.isArray(boards) && boards.every((board) => typeof board === "string") ? boards : null;
  } catch {
    return null;
  }
}

/** What was kept of this message. Nothing when no employee sent it. */
export function senderOf(chat: BotChat, messageId: string): SentMessage | undefined {
  const row = initDb().prepare(
    `SELECT employee, labelled, boards FROM connector_sent_messages WHERE connector = ? AND bot = ? AND channel = ? AND message_id = ?`,
  ).get(chat.connector, chat.bot, chat.channel, messageId) as { employee: string; labelled: number; boards: string | null } | undefined;
  return row && { employee: row.employee, labelled: row.labelled === 1, boards: readBoards(row.boards) };
}
