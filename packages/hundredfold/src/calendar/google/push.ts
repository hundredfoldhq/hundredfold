import type { GoogleCalendarClient, GoogleEventWrite } from "./client.js";
import { deleteSyncRow, listSyncRows, saveSyncRow, type SyncRow } from "./events-store.js";
import { GoogleError } from "./http.js";
import { ownEventId, sameShape, type EventShape } from "./shape.js";
import type { SyncContext } from "./context.js";
import { LOOK_BACK_MS } from "../time.js";
import { wantedEvents, wantedKey, type Wanted } from "./wanted.js";

/**
 * Bring Hundredfold's own calendar in Google to what it should hold (FR-061, FR-065). Only what Hundredfold has
 * changed since it last wrote is sent: a change the user made in Google is never written over unless Hundredfold's
 * side changes too. Every write of an event goes through `ownEvent`, so none is sent without its marker.
 */

/** The private extended property every event Hundredfold makes carries (FR-062). */
export const MARKER = "hundredfold";

/** The other form of time is nulled, so an all-day event can become a timed one and back. */
const times = (value: string, allDay: boolean) => (allDay ? { date: value, dateTime: null } : { dateTime: value, date: null });

export function ownEvent(event: Wanted): GoogleEventWrite {
  const { shape } = event;
  return {
    status: "confirmed",
    summary: shape.title,
    start: times(shape.start, shape.allDay),
    end: times(shape.end, shape.allDay),
    visibility: "private",
    transparency: event.busy ? "opaque" : "transparent",
    extendedProperties: {
      private: { [MARKER]: "1", hundredfoldKind: event.kind, hundredfoldId: event.ref, hundredfoldVersion: String(event.version) },
    },
  };
}

const statusOf = (err: unknown): number | undefined => (err instanceof GoogleError ? err.status : undefined);

/** Insert under our own id; an id Google already holds (a removed event, or a write we never recorded) is patched. */
async function create(client: GoogleCalendarClient, calendarId: string, eventId: string, body: GoogleEventWrite): Promise<void> {
  try {
    await client.insertEvent(calendarId, { ...body, id: eventId });
  } catch (err) {
    if (statusOf(err) !== 409) throw err;
    await client.patchEvent(calendarId, eventId, body);
  }
}

async function update(client: GoogleCalendarClient, row: SyncRow, body: GoogleEventWrite): Promise<void> {
  try {
    await client.patchEvent(row.calendarId, row.eventId, body);
  } catch (err) {
    if (statusOf(err) !== 404 && statusOf(err) !== 410) throw err;
    await create(client, row.calendarId, row.eventId, body);
  }
}

const agreed = (shape: EventShape) => ({ wanted: shape, seen: shape, dismissed: false });

async function write(context: SyncContext, calendarId: string, event: Wanted, row: SyncRow | undefined): Promise<void> {
  const current = row?.calendarId === calendarId ? row : undefined;
  if (current && sameShape(current.wanted, event.shape)) return;
  const eventId = current?.eventId ?? ownEventId(context.owner, calendarId, event.kind, event.ref);
  if (current) await update(context.client, current, ownEvent(event));
  else await create(context.client, calendarId, eventId, ownEvent(event));
  context.ifStillConnected((db) => saveSyncRow(db, {
    owner: context.owner, kind: event.kind, ref: event.ref, calendarId, eventId, todoId: event.todoId, ...agreed(event.shape),
  }));
}

const isOpen = (context: SyncContext, todoId: string | null): boolean =>
  context.db.prepare("SELECT 1 FROM work_items WHERE id = ? AND status NOT IN ('done', 'cancelled')").get(todoId) !== undefined;

/**
 * A row Hundredfold no longer wants an event for. One removed in Google is remembered while it still keeps a block
 * out of its old slot; one that has only aged out of the window stays as it is.
 */
async function retire(context: SyncContext, row: SyncRow): Promise<void> {
  const past = row.seen.end < new Date(context.now - (row.dismissed ? 0 : LOOK_BACK_MS)).toISOString();
  const open = isOpen(context, row.todoId);
  if (row.dismissed && open && row.kind === "block" && !past) return;
  if (!row.dismissed && open && past) return;
  if (!row.dismissed) await context.client.deleteEvent(row.calendarId, row.eventId);
  context.ifStillConnected((db) => deleteSyncRow(db, row));
}

/** One event Google will not take is passed over, so it does not hold back the rest; it is reported afterwards. */
async function each<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  let refused: unknown;
  for (const item of items) {
    try {
      await run(item);
    } catch (err) {
      if (!(err instanceof GoogleError && err.kind === "refused")) throw err;
      refused = err;
    }
  }
  if (refused) throw refused;
}

/** `strays` are marked events on the calendar that no row knows: any still unclaimed after writing is removed. */
export async function pushOwnEvents(context: SyncContext, calendarId: string, strays: readonly string[] = []): Promise<void> {
  const { owner, now, hideTitles } = context;
  const wanted = wantedEvents({ db: context.db, owner, now, hideTitles });
  const rows = new Map(listSyncRows(context.db, owner).filter((row) => row.kind !== "link")
    .map((row) => [wantedKey(row.kind, row.ref), row]));
  await each([...wanted], ([key, event]) => write(context, calendarId, event, rows.get(key)));
  await each([...rows].filter(([key]) => !wanted.has(key)), ([, row]) => retire(context, row));
  const known = new Set(listSyncRows(context.db, owner).map((row) => row.eventId));
  await each(strays.filter((id) => !known.has(id)), (id) => context.client.deleteEvent(calendarId, id));
}
