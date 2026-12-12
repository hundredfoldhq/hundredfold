/**
 * A message that waits in the queue is logged when it is accepted, but read when
 * its turn starts. The turn running in between keeps writing to the transcript
 * (its tool calls, and its final answer at settle), so a row stamped at
 * acceptance sorts above the answer it waited behind. Moving it to the end of
 * the transcript when its turn starts makes stored order the order the engine
 * read things in, which is the order every reader (reload, pagination, search
 * context) already sorts by.
 *
 * Only `user` rows move. A notification (a child's callback, a relay) is a
 * banner shown where it arrived; it is not something the reader typed and is
 * left where it is.
 */
import { initDb } from "../shared/db.js";
import { parseDispatchPayload } from "./queue-dispatch.js";

/** Meta key keeping when a moved message was first accepted. */
export const QUEUED_AT_META_KEY = "queuedAt";

interface DeliveredRow { id: string; timestamp: number }

/** The user rows a queue row's turn reads: its own message and any that send-now folded into it, in send order. */
function deliveredRows(db: ReturnType<typeof initDb>, sessionId: string, queueItemId: string): DeliveredRow[] {
  const item = db.prepare("SELECT message_id AS messageId, dispatch_payload FROM queue_items WHERE id = ? AND session_id = ?")
    .get(queueItemId, sessionId) as { messageId: string | null; dispatch_payload: string | null } | undefined;
  if (!item) return [];
  const ids = [...new Set([
    ...(parseDispatchPayload(item.dispatch_payload)?.foldedMessageIds ?? []),
    ...(item.messageId ? [item.messageId] : []),
  ])];
  if (ids.length === 0) return [];
  return db.prepare(
    `SELECT id, timestamp FROM messages WHERE session_id = ? AND role = 'user' AND id IN (${ids.map(() => "?").join(", ")})
     ORDER BY timestamp ASC, COALESCE(seq, 0) ASC, rowid ASC`,
  ).all(sessionId, ...ids) as DeliveredRow[];
}

/**
 * Put the user messages a starting turn reads after everything already in the
 * session's transcript, keeping their own order and their first-accepted time in
 * meta. Rows already last stay as they are. Returns the ids of the user messages
 * the turn reads, moved or not, for the live view to place the same way.
 */
export function placeDeliveredMessages(sessionId: string, queueItemId: string | undefined, now = Date.now()): string[] {
  if (!queueItemId) return [];
  const db = initDb();
  return db.transaction((): string[] => {
    const rows = deliveredRows(db, sessionId, queueItemId);
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const latestOther = (db.prepare(
      `SELECT MAX(timestamp) AS ts FROM messages WHERE session_id = ? AND id NOT IN (${ids.map(() => "?").join(", ")})`,
    ).get(sessionId, ...ids) as { ts: number | null }).ts;
    if (latestOther === null || rows[0].timestamp > latestOther) return ids;
    const base = Math.max(now, latestOther + 1);
    const move = db.prepare(
      `UPDATE messages SET timestamp = ?,
         meta = CASE WHEN json_extract(COALESCE(meta, '{}'), '$.${QUEUED_AT_META_KEY}') IS NULL
                     THEN json_set(COALESCE(meta, '{}'), '$.${QUEUED_AT_META_KEY}', timestamp) ELSE meta END
       WHERE id = ?`,
    );
    rows.forEach((row, index) => move.run(base + index, row.id));
    return ids;
  }).immediate();
}
