import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";

/** One bot's side of one chat, which is what a message id is unique within. */
export interface BotChat {
  connector: string;
  /** The platform's own id for the bot. */
  bot: string;
  channel: string;
}

/** How many messages of one chat are remembered. A reply to an older one is routed as if no employee had sent it. */
export const REMEMBERED_PER_CHAT = 1_000;

/** Never throws: the message has already landed, and failing its send now would have it sent twice. */
export function recordSender(chat: BotChat, messageId: string, employee: string, labelled = false): void {
  const { connector, bot, channel } = chat;
  try {
    const db = initDb();
    db.prepare(
      `INSERT OR REPLACE INTO connector_sent_messages (connector, bot, channel, message_id, employee, labelled, sent_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(connector, bot, channel, messageId, employee, labelled ? 1 : 0, new Date().toISOString());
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

/** The employee whose message this is, and whether it was headed with their name. Nothing when no employee sent it. */
export function senderOf(chat: BotChat, messageId: string): { employee: string; labelled: boolean } | undefined {
  const row = initDb().prepare(
    `SELECT employee, labelled FROM connector_sent_messages WHERE connector = ? AND bot = ? AND channel = ? AND message_id = ?`,
  ).get(chat.connector, chat.bot, chat.channel, messageId) as { employee: string; labelled: number } | undefined;
  return row && { employee: row.employee, labelled: row.labelled === 1 };
}
