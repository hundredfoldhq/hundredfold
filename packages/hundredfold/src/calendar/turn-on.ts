import { logger } from "../shared/logger.js";
import { makePlanner, type PlannerOutcome } from "./planner.js";
import { seedConfigFile } from "./runs/config.js";
import type { CalendarRequest } from "./request.js";

/**
 * What a calendar gets when it is turned on: its config file, the planner named in it where its person may have one, and, the
 * first time, the hourly job (FR-051, FR-052, call C86). Making the planner never stops the calendar being turned on: what
 * came of it is returned, and never thrown. A calendar that was on already is not given one (`planner: false`): that is offered.
 */
export function turnOnCalendar(r: CalendarRequest, owner: string, options: { planner?: boolean } = {}): PlannerOutcome | undefined {
  try {
    seedConfigFile(owner);
  } catch (error) {
    // The calendar works on the defaults without the file.
    logger.warn(`[calendar] could not seed the config file of ${owner}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const planner = options.planner === false ? undefined : makePlanner({ getConfig: r.deps.getConfig, emit: r.deps.emit }, owner);
  r.deps.turnedOn();
  return planner;
}
