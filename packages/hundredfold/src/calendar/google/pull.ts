import type { Database as DatabaseType } from "better-sqlite3";
import { logger } from "../../shared/logger.js";
import type { EventRead, GoogleCalendar, GoogleEvent } from "./client.js";
import { readSyncTokens, saveConnectionSettings, saveSyncToken, type GoogleConnection } from "./connections.js";
import type { SyncContext } from "./context.js";
import { deleteEventRow, listEvents, listSyncRows, saveEvent } from "./events-store.js";
import { GoogleError } from "./http.js";
import { linkRef } from "./shape.js";
import { LOOK_BACK_MS } from "./wanted.js";

/** Read what changed on the calendars the owner chose (FR-063). */

export interface Pulled {
  /** Linked events found deleted or declined, by their link ref. */
  gone: Set<string>;
  /** True when any stored event changed. */
  changed: boolean;
}

/** A linked event a full read no longer holds is gone, unless it has only aged out of what is read. */
function missingLinks(context: SyncContext, calendarId: string, events: readonly GoogleEvent[]): string[] {
  const held = new Set(events.map((event) => event.id));
  const since = new Date(context.now - LOOK_BACK_MS).toISOString();
  return listSyncRows(context.db, context.owner)
    .filter((row) => row.kind === "link" && row.calendarId === calendarId && !held.has(row.eventId) && row.seen.end >= since)
    .map((row) => row.ref);
}

/** A full read replaces what was held; rows it brings again keep what was added to them. */
function replaceHeld(context: SyncContext, db: DatabaseType, calendarId: string, events: readonly GoogleEvent[], pulled: Pulled): void {
  for (const ref of missingLinks(context, calendarId, events)) pulled.gone.add(ref);
  const held = new Set(events.map((event) => event.id));
  for (const event of listEvents(db, context.owner)) {
    if (event.calendarId === calendarId && !held.has(event.eventId)) deleteEventRow(db, context.owner, calendarId, event.eventId);
  }
}

function store(context: SyncContext, calendar: { id: string; owned: boolean }, read: EventRead, pulled: Pulled): void {
  context.ifStillConnected((db) => {
    const { owner } = context;
    if (read.full) replaceHeld(context, db, calendar.id, read.events, pulled);
    for (const event of read.events) {
      // A meeting the user declined is not on their calendar, as one deleted is not.
      if (event.cancelled || event.declined) {
        deleteEventRow(db, owner, calendar.id, event.id);
        pulled.gone.add(linkRef(calendar.id, event.id));
      } else saveEvent(db, owner, calendar, event);
    }
    saveSyncToken(db, owner, calendar.id, read.nextSyncToken);
    pulled.changed ||= read.full || read.events.length > 0;
  });
}

const isMissing = (err: unknown): boolean => err instanceof GoogleError && err.kind === "not_found";

export async function pullCalendars(
  context: SyncContext, connection: GoogleConnection, calendars: readonly GoogleCalendar[],
): Promise<Pulled> {
  const pulled: Pulled = { gone: new Set(), changed: false };
  const owned = new Map(calendars.map((calendar) => [calendar.id, calendar.owned]));
  const tokens = readSyncTokens(context.db, context.owner);
  const timeMin = new Date(context.now - LOOK_BACK_MS).toISOString();
  for (const chosen of connection.readCalendars) {
    try {
      const read = await context.client.listEvents(chosen.id, { syncToken: tokens[chosen.id], timeMin });
      store(context, { id: chosen.id, owned: owned.get(chosen.id) ?? false }, read, pulled);
    } catch (err) {
      if (!isMissing(err)) throw err;
      // The calendar itself is gone, or no longer shared: it is not read any more.
      logger.info(`[calendar] a calendar ${context.owner} read is gone from Google`);
      context.ifStillConnected((db) => saveConnectionSettings(db, context.owner,
        { readCalendars: connection.readCalendars.filter((calendar) => calendar.id !== chosen.id) }));
      pulled.changed = true;
    }
  }
  return pulled;
}
