import type { Database as DatabaseType } from "better-sqlite3";
import { periodStarts } from "../../calendar/runs/gates.js";
import { ownerTimeZone } from "../../calendar/store.js";
import { addDays, localDate } from "../../calendar/time.js";
import type { HundredfoldConfig } from "../../shared/types.js";

/**
 * The month a member's allowance is counted in (call C96). It is the month the scheduler's own limits use (`periodStarts`): from
 * the start of the first of the month to the start of the next, in the time zone of the calendar of the person (`ownerTimeZone`:
 * the member's own, else the instance's). A turn counts in the month it ran, so a chat begun last month has this month's turns in this
 * month, and a figure never carries over.
 */

/** Where this month began, and the day the next does, for the person whose calendar sets the zone. */
export function monthOfPerson(db: DatabaseType, config: HundredfoldConfig, person: string, now: number): { since: string; startsAgain: string; zone: string } {
  const zone = ownerTimeZone(db, person, config);
  const { month } = periodStarts(now, zone);
  const first = `${localDate(now, zone).slice(0, 8)}01`;
  // A month is never shorter than 28 days or longer than 31, so 31 days on from the 1st is always in the next month.
  const next = `${addDays(first, 31).slice(0, 8)}01`;
  return { since: month, startsAgain: next, zone };
}
