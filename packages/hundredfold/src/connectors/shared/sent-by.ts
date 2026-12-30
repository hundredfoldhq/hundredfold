import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";

/** How many messages of one chat are remembered. A reply to an older one is routed as if no employee had sent it. */
export const REMEMBERED_PER_CHAT = 1_000;

/** Never throws: the message has already landed, and failing its send now would have it sent twice. */
export function recordSender(connector: string, channel: string, messageId: string, employee: string, now = new Date()): void {
  try {
    const db = initDb();
    db.prepare(
      `INSERT OR REPLACE INTO connector_sent_messages (connector, channel, message_id, employee, sent_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(connector, channel, messageId, employee, now.toISOString());
    // A replaced or new row takes the highest rowid, so rowid order is the order of sending.
    db.prepare(
      `DELETE FROM connector_sent_messages WHERE rowid IN (
         SELECT rowid FROM connector_sent_messages WHERE connector = ? AND channel = ? ORDER BY rowid DESC LIMIT -1 OFFSET ?)`,
    ).run(connector, channel, REMEMBERED_PER_CHAT);
  } catch (err) {
    logger.warn(`[${connector}] Could not record who sent message ${messageId}: ${err instanceof Error ? err.message : err}`);
  }
}

/** The employee whose message this is, or nothing when no employee sent it. */
export function senderOf(connector: string, channel: string, messageId: string): string | undefined {
  return initDb().prepare(
    `SELECT employee FROM connector_sent_messages WHERE connector = ? AND channel = ? AND message_id = ?`,
  ).pluck().get(connector, channel, messageId) as string | undefined;
}
