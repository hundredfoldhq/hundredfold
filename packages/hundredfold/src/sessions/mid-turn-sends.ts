import { getQueueItem } from "./queue-item-registry.js";

/**
 * The queue rows whose sender asked for them to be read inside the running turn (`interrupt: true`) and was
 * not yet told they were. One still pending after the watch's window is reported to its sender, however busy
 * the turn looks (gateway/lateral-send-watch.ts). Held in memory: after a restart the turn they were meant
 * for is over, and the rows run as any queued message does.
 */
const midTurn = new Set<string>();

export function noteMidTurnSend(queueItemId: string): void {
  for (const id of midTurn) {
    const status = getQueueItem(id)?.status;
    if (status !== "pending" && status !== "running") midTurn.delete(id);
  }
  midTurn.add(queueItemId);
}

export function isMidTurnSend(queueItemId: string): boolean {
  return midTurn.has(queueItemId);
}
