import { initDb } from "../shared/db.js";

/**
 * Marks the queue rows whose sender was promised they would be read inside the running turn (`interrupt:
 * true`). One still pending after the watch's window is reported to its sender, however busy the turn looks
 * (gateway/lateral-send-watch.ts). Kept on the row: after a crash the turn it was waiting in is replayed
 * first, and the message is still unread behind it.
 */
export function setMidTurnSend(queueItemId: string, awaited: boolean): void {
  initDb().prepare("UPDATE queue_items SET mid_turn = ? WHERE id = ?").run(awaited ? 1 : 0, queueItemId);
}
