import { settleHundredfoldAttachGate } from "../mcp/attachment.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { nextDispatchScheduleAt, onDispatchScheduleChanged } from "../work-items/dispatch-schedule.js";
import type { ApiContext } from "./api.js";
import { emitTodoProjectionEvent } from "./api.js";
import { fireDueDispatchSchedules, type FireOptions } from "./dispatch-schedule-fire.js";

/** The longest the ticker sleeps. Dispatches armed by a second gateway process, or by an older build, are found within it. */
export const DISPATCH_TICK_MS = 30_000;
/** The first look after boot waits this long, so the rest of the gateway is up before a Dispatcher starts. */
export const DISPATCH_BOOT_DELAY_MS = 3_000;
/** A floor on the sleep, so a due row that somehow stays armed cannot spin the loop. */
const MIN_SLEEP_MS = 250;

export interface DispatchTickerOptions extends FireOptions {
  tickMs?: number;
  bootDelayMs?: number;
}

/**
 * Due dispatches were left armed because the company toolset's check had not answered. Looking again at the next 250 ms
 * floor would spin for as long as the check takes, so the ticker waits for its verdict (the 30-second pass is the backstop).
 */
function lookAgainWhenToolsetAnswers(now: () => void, soon: () => void): { whenToolsetAnswers(): void } {
  let waiting = false;
  return {
    whenToolsetAnswers() {
      if (waiting) return;
      const settling = settleHundredfoldAttachGate({ includeBoot: true });
      if (!settling) { soon(); return; }
      waiting = true;
      void settling.then(() => {
        waiting = false;
        now();
      });
    },
  };
}

/**
 * The clock for scheduled dispatches: looks at the armed ones after boot, every 30 seconds, whenever one is armed or its
 * date moved, and at the earliest armed date, so a dispatch fires when it is due rather than at the next 30-second pass.
 * A dispatch that came due while the gateway was down fires on the first look after boot, however late.
 */
export function startDispatchScheduleTicker(context: ApiContext, opts: DispatchTickerOptions = {}): () => void {
  const tickMs = opts.tickMs ?? DISPATCH_TICK_MS;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const arm = (delayMs: number): void => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(pass, delayMs);
    timer.unref?.();
  };

  const nextDelay = (): number => {
    const next = nextDispatchScheduleAt(initDb());
    return next === undefined ? tickMs : Math.min(tickMs, Math.max(next - Date.now(), MIN_SLEEP_MS));
  };

  function pass(): void {
    if (stopped) return;
    let deferredTally = false;
    try {
      const tally = fireDueDispatchSchedules(context, {
        emitProjectionEvent: (id, action) => emitTodoProjectionEvent(context, id, action),
        ...opts,
      });
      deferredTally = tally.deferred > 0;
      if (deferredTally) logger.info(`Scheduled dispatches: ${tally.deferred} held until the hundredfold toolset check answers`);
      const fired = tally.fired + tally.skipped + tally.failed;
      if (fired > 0) logger.info(`Scheduled dispatches: ${tally.fired} started, ${tally.skipped} skipped, ${tally.failed} failed`);
    } catch (error) {
      logger.error(`Scheduled dispatch pass failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      arm(deferredTally ? tickMs : nextDelay());
    } catch {
      arm(tickMs);
    }
    if (deferredTally) lookAgain.whenToolsetAnswers();
  }

  const lookAgain = lookAgainWhenToolsetAnswers(() => arm(0), () => arm(MIN_SLEEP_MS));
  const unsubscribe = onDispatchScheduleChanged(() => arm(0));
  arm(opts.bootDelayMs ?? DISPATCH_BOOT_DELAY_MS);
  return () => {
    stopped = true;
    unsubscribe();
    if (timer) clearTimeout(timer);
  };
}
