import { logger } from "../shared/logger.js";
import { fireScheduledMessage, type ScheduledMessageFireDeps } from "./scheduled-message-fire.js";
import {
  earliestPendingScheduledSendAt,
  failStrandedScheduledMessages,
  listDueScheduledMessageIds,
  type ScheduledMessage,
} from "./scheduled-messages.js";

/**
 * The clock behind send-later messages. It sleeps until the earliest pending
 * `send_at` (never more than a minute, so a row written by another process is
 * noticed), is re-armed by every write, and runs once at boot, when anything
 * that fell due while the gateway was down fires late rather than not at all.
 *
 * Correctness does not rest on this loop being single-flight: a row is taken by
 * one conditional UPDATE (`claimScheduledMessage`), so two sweeps racing for it
 * send it once. The single-flight guard is only to keep sends from overlapping.
 */

export const TICK_MAX_SLEEP_MS = 60_000;
const TICK_MIN_SLEEP_MS = 250;
const DUE_BATCH = 50;

export const STRANDED_SENDING_ERROR =
  "The gateway stopped while this was being sent; check the chat before sending it again.";

export interface ScheduledMessageTickerDeps extends ScheduledMessageFireDeps {
  /** Tell every view of this session its scheduled strip changed. */
  emit?: (sessionId: string) => void;
}

/** Fire every row that is due now, oldest first. Returns how many were sent or failed (claimed). */
export async function sweepScheduledMessages(deps: ScheduledMessageTickerDeps = {}): Promise<number> {
  const now = deps.now?.() ?? new Date();
  let claimed = 0;
  for (const id of listDueScheduledMessageIds(now, DUE_BATCH)) {
    try {
      const result = await fireScheduledMessage(id, {
        ...deps,
        onChanged: (message: ScheduledMessage) => deps.emit?.(message.targetSessionId),
      });
      if (result) claimed += 1;
    } catch (error) {
      logger.error(`[scheduled-messages] ${id} could not be sent: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return claimed;
}

interface TickerState {
  deps: ScheduledMessageTickerDeps;
  timer?: NodeJS.Timeout;
  running: boolean;
  again: boolean;
  stopped: boolean;
}

let state: TickerState | undefined;

function sleepMs(now: number): number {
  const next = earliestPendingScheduledSendAt();
  if (next === undefined) return TICK_MAX_SLEEP_MS;
  return Math.min(TICK_MAX_SLEEP_MS, Math.max(TICK_MIN_SLEEP_MS, next - now));
}

function arm(ticker: TickerState): void {
  if (ticker.stopped || ticker.running) return;
  if (ticker.timer) clearTimeout(ticker.timer);
  const now = ticker.deps.now?.().getTime() ?? Date.now();
  ticker.timer = setTimeout(() => void tick(ticker), sleepMs(now));
  ticker.timer.unref?.();
}

async function tick(ticker: TickerState): Promise<void> {
  if (ticker.stopped) return;
  if (ticker.running) {
    ticker.again = true;
    return;
  }
  ticker.running = true;
  try {
    do {
      ticker.again = false;
      await sweepScheduledMessages(ticker.deps);
    } while (ticker.again && !ticker.stopped);
  } catch (error) {
    logger.error(`[scheduled-messages] sweep failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    ticker.running = false;
    arm(ticker);
  }
}

/** A write changed what is pending: look again now (a row due this instant fires without waiting for the sleep). */
export function nudgeScheduledMessageTicker(): void {
  if (!state || state.stopped) return;
  if (state.timer) clearTimeout(state.timer);
  state.timer = undefined;
  void tick(state);
}

/**
 * Start the ticker. Rows a stopped gateway left `sending` are failed first,
 * never retried (at most once), and the first sweep is the boot catch-up.
 * Start it only once the gateway accepts requests: the sends go through it.
 */
export function startScheduledMessageTicker(deps: ScheduledMessageTickerDeps = {}): () => void {
  stopScheduledMessageTicker();
  const ticker: TickerState = { deps, running: false, again: false, stopped: false };
  state = ticker;
  try {
    for (const message of failStrandedScheduledMessages(STRANDED_SENDING_ERROR, deps.now?.())) {
      logger.warn(`[scheduled-messages] ${message.id} was mid-send when the gateway stopped; marked failed`);
      deps.emit?.(message.targetSessionId);
    }
  } catch (error) {
    logger.error(`[scheduled-messages] boot recovery failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  void tick(ticker);
  return stopScheduledMessageTicker;
}

export function stopScheduledMessageTicker(): void {
  if (!state) return;
  state.stopped = true;
  if (state.timer) clearTimeout(state.timer);
  state = undefined;
}
