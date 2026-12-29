import { initDb } from "../shared/db.js";
import { isCompactCommand } from "../shared/skill-commands.js";
import { isAutoCompacting } from "./auto-compaction.js";

type TurnStatus = "running" | "pending";

/**
 * The `/compact` turns that leave no queue row: the session manager queues a
 * connector's in memory. Each is held from the moment it is accepted until its
 * slot is done. In memory like that slot, so a restart loses both.
 */
const rowless = new Map<string, Set<{ status: TurnStatus }>>();

/** Queue a turn that has no queue row, so that the checks below still see it when it is a `/compact`. */
export async function enqueueRowlessTurn(
  sessionId: string,
  prompt: string,
  enqueue: (slot: () => Promise<void>) => Promise<void>,
  turn: () => Promise<void>,
): Promise<void> {
  if (!isCompactCommand(prompt)) return enqueue(turn);
  const held: { status: TurnStatus } = { status: "pending" };
  const turns = rowless.get(sessionId) ?? new Set();
  rowless.set(sessionId, turns.add(held));
  try {
    await enqueue(() => {
      held.status = "running";
      return turn();
    });
  } finally {
    turns.delete(held);
    if (turns.size === 0) rowless.delete(sessionId);
  }
}

/**
 * The prompts of the turns a session is running or has accepted and not yet
 * started, with the running ones first. Internal rows count: a compaction a
 * session asked for itself (`compact_session`) is queued as a notification.
 */
function openTurnPrompts(sessionId: string, statuses: readonly TurnStatus[]): string[] {
  const db = initDb();
  const marks = statuses.map(() => "?").join(", ");
  const rows = db.prepare(`SELECT prompt FROM queue_items WHERE session_id = ? AND status IN (${marks})`)
    .all(sessionId, ...statuses) as Array<{ prompt: string }>;
  return rows.map((row) => row.prompt);
}

/** Whether an automatic compaction, or a `/compact` turn in one of `statuses`, is open for the session. */
function compactionOpen(sessionId: string, statuses: readonly TurnStatus[]): boolean {
  return isAutoCompacting(sessionId)
    || [...(rowless.get(sessionId) ?? [])].some((turn) => statuses.includes(turn.status))
    || openTurnPrompts(sessionId, statuses).some(isCompactCommand);
}

/** Whether the session is compacting right now: an automatic compaction in front of its message, or a running `/compact` turn. */
export function compactionRunning(sessionId: string): boolean {
  return compactionOpen(sessionId, ["running"]);
}

/**
 * Whether a compaction is under way for the session, or next in line for it: an
 * automatic one in front of its message, or an operator's or the session's own
 * `/compact` turn, running or queued. A compaction runs to completion, so a new
 * message waits behind it rather than cutting it off (a running one would be
 * thrown away half-done and never shrink the context) or jumping ahead of it
 * (a queued one would be folded into or run behind the message). A stop still stops it.
 */
export function compactionInFlight(sessionId: string): boolean {
  return compactionOpen(sessionId, ["running", "pending"]);
}
