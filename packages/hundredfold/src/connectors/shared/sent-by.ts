import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";

/** Never throws: the message has already landed, and failing its send now would have it sent twice. */
export function recordSender(connector: string, channel: string, messageId: string, employee: string, now = new Date()): void {
  try {
    initDb().prepare(
      `INSERT OR REPLACE INTO connector_sent_messages (connector, channel, message_id, employee, sent_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(connector, channel, messageId, employee, now.toISOString());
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
