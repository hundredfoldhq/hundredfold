import { logger } from "../shared/logger.js";
import { seedConfigFile } from "./runs/config.js";
import type { CalendarRequest } from "./request.js";

/** What a calendar gets when it is turned on: its config file and, the first time, the hourly job (FR-051, FR-052). */
export function turnOnCalendar(r: CalendarRequest, owner: string): void {
  try {
    seedConfigFile(owner);
  } catch (error) {
    // The calendar works on the defaults without the file.
    logger.warn(`[calendar] could not seed the config file of ${owner}: ${error instanceof Error ? error.message : String(error)}`);
  }
  r.deps.turnedOn();
}
