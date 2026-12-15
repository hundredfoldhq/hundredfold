import { loadJobs } from "../cron/jobs.js";
import { nextFireAt } from "../cron/next-fire.js";
import { armedActionJob, reloadScheduler } from "../cron/scheduler.js";
import type { GoogleSync } from "../calendar/google/sync.js";
import { CalendarRepair } from "../calendar/repair-service.js";
import { calendarJobOverrides, ensureCalendarJob } from "../calendar/runs/job.js";
import { CalendarRuns } from "../calendar/runs/service.js";
import { gatewaySpawn } from "../calendar/runs/session.js";
import { getSession } from "../sessions/registry.js";
import { logger } from "../shared/logger.js";
import { getWorkItem } from "../work-items/store.js";
import type { ApiContext } from "./api.js";
import { interruptSessionTurn } from "./session-interrupt.js";

/** The calendar's scheduler runs as the gateway wires them: sessions, the cron job and what it tells the web. */

export function calendarRunsOf(context: ApiContext, announce: (todoId: string) => void): CalendarRuns {
  return (context.calendarRuns ??= new CalendarRuns({
    config: () => context.getConfig(),
    repair: () => (context.calendarRepair ??= new CalendarRepair({ config: () => context.getConfig() })),
    spawn: gatewaySpawn(context),
    beforeRun: (owner) => context.googleSync?.sync(owner),
    stopSession: (sessionId, reason) => {
      const session = getSession(sessionId);
      if (session) interruptSessionTurn(context, session, `Interrupted: ${reason}`, reason);
    },
    announce: (todoId) => {
      if (getWorkItem(todoId)) announce(todoId);
    },
    job: () => calendarJobOverrides(loadJobs()),
    nextTick: (now) => nextFireAt(armedActionJob("calendar"), now),
  }));
}

/** A change read from Google, to busy time or to which calendars are read, is something to plan around (FR-054). */
export function followGoogle(runs: CalendarRuns, sync: GoogleSync): () => void {
  return sync.onExternalChanges((owner, cause) => runs.request(owner, "sync", cause));
}

/**
 * Seed the `calendar` cron job, and, when a calendar has just been turned on, switch it on the first time (FR-052). A jobs file that
 * cannot be written is logged: turning a calendar on still works, with runs started by hand and by changes.
 */
export function turnCalendarJobOn(turnedOn = true): void {
  try {
    const jobs = ensureCalendarJob({ turnedOn });
    if (jobs) reloadScheduler(jobs);
  } catch (error) {
    logger.warn(`[calendar] could not set up the "calendar" cron job: ${error instanceof Error ? error.message : String(error)}`);
  }
}
