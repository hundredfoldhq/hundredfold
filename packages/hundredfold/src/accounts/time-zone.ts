import { ownerTimeZone, readCalendarOwner, setOwnerTimeZone, type CalendarConfigSource } from "../calendar/store.js";
import { canonicalTimeZone } from "../calendar/time.js";
import { initDb } from "../shared/db.js";

/**
 * A person's own time zone (FR-011), kept in `calendar_owners` whether or not their calendar is on, because
 * dates with times are read and shown in it either way. So these routes do not wait on `calendar.enabled`.
 */

export function timeZoneBody(owner: string, config: CalendarConfigSource) {
  const db = initDb();
  return { owner, timeZone: ownerTimeZone(db, owner, config), isDefault: !readCalendarOwner(db, owner)?.timeZone };
}

/** Apply `{ timeZone }` (an IANA name, or null for the instance's), returning the reason it cannot be. */
export function writeTimeZone(owner: string, body: Record<string, unknown>): string | undefined {
  const extra = Object.keys(body).find((key) => key !== "timeZone");
  if (extra !== undefined) return `Unsupported field: ${extra}`;
  const zone = body.timeZone === null ? null : canonicalTimeZone(body.timeZone);
  if (zone === undefined) return "timeZone must be an IANA time zone or null";
  setOwnerTimeZone(initDb(), owner, zone);
  return undefined;
}
