import { errorCode, GoogleError, send, withBackoff, type GoogleReply, type GoogleTransport, type Sleep } from "./http.js";

/** The parts of Google's Calendar API the sync uses, over `fetch`. No SDK (specs/013-todo-calendar/research.md R6). */

const API = "https://www.googleapis.com/calendar/v3";

/** Enough for any calendar at 2500 events a page; past it, Google is paging in circles. */
const MAX_PAGES = 200;

/**
 * What an incremental read asks for. Descriptions, and who else is invited, are left out (FR-063): only whether
 * each attendee is the user, and whether the user declined.
 */
export const EVENT_FIELDS = "nextPageToken,nextSyncToken,items(id,status,etag,updated,summary,transparency,start,end,"
  + "organizer(self),attendees(self,responseStatus),attendeesOmitted,extendedProperties/private)";

export interface GoogleCalendar {
  id: string;
  name: string;
  primary: boolean;
  /** The user's own calendar, as the calendar list tells it (research R7). */
  owned: boolean;
}

export interface GoogleEventTimes {
  /** An instant, or a date for an all-day event. */
  start: string;
  end: string;
  allDay: boolean;
}

export interface GoogleLiveEvent extends GoogleEventTimes {
  id: string;
  cancelled: false;
  title: string;
  busy: boolean;
  organizerSelf: boolean;
  /** The user said no to it. */
  declined: boolean;
  /** People (and rooms) invited besides the user. */
  attendeeCount: number;
  etag: string;
  updated: string;
  /** The private extended properties, where Hundredfold marks its own events. */
  private: Record<string, string>;
}

export type GoogleEvent = GoogleLiveEvent | { id: string; cancelled: true };

export interface EventRead {
  events: GoogleEvent[];
  /** Pass back to read only what changed since. */
  nextSyncToken: string;
  /** True when `events` is everything from `timeMin` on, to replace what was held. */
  full: boolean;
}

/**
 * Whether Hundredfold may change an event's title and time (FR-064): the user organises it, nobody else is
 * invited, and it is on a calendar of their own.
 */
export function isEditable(event: GoogleLiveEvent, calendar: Pick<GoogleCalendar, "owned">): boolean {
  return calendar.owned && event.organizerSelf && event.attendeeCount === 0;
}

type Obj = Record<string, unknown>;

const object = (value: unknown): Obj => (typeof value === "object" && value !== null ? value as Obj : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

function eventTimes(raw: Obj): GoogleEventTimes | undefined {
  const start = object(raw.start);
  const end = object(raw.end);
  const allDay = typeof start.date === "string";
  const times = { start: text(allDay ? start.date : start.dateTime), end: text(allDay ? end.date : end.dateTime), allDay };
  return times.start && times.end ? times : undefined;
}

function privateProperties(raw: Obj): Record<string, string> {
  const properties = object(object(raw.extendedProperties).private);
  return Object.fromEntries(Object.entries(properties).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function invitations(raw: Obj): { attendeeCount: number; declined: boolean } {
  const attendees = list(raw.attendees).map(object);
  const others = attendees.filter((attendee) => attendee.self !== true).length;
  return {
    // A list Google cut short hides people, so it counts as having some.
    attendeeCount: others + (raw.attendeesOmitted === true ? 1 : 0),
    declined: attendees.some((attendee) => attendee.self === true && attendee.responseStatus === "declined"),
  };
}

function toEvent(value: unknown): GoogleEvent | undefined {
  const raw = object(value);
  const id = text(raw.id);
  if (!id) return undefined;
  if (raw.status === "cancelled") return { id, cancelled: true };
  const times = eventTimes(raw);
  if (!times) return undefined;
  const { attendeeCount, declined } = invitations(raw);
  return {
    ...times,
    id,
    cancelled: false,
    title: text(raw.summary),
    busy: raw.transparency !== "transparent" && !declined,
    declined,
    organizerSelf: object(raw.organizer).self === true,
    attendeeCount,
    etag: text(raw.etag),
    updated: text(raw.updated),
    private: privateProperties(raw),
  };
}

function toCalendars(items: unknown[]): GoogleCalendar[] {
  const entries = items.map(object).filter((entry) => text(entry.id) !== "");
  // The primary calendar's id is the account's address, which `dataOwner` names on the user's own secondary ones.
  // Full rights are not ownership: a colleague's primary calendar shared with them reads `owner` and names no
  // `dataOwner`, as a room's does. So anything that does not say it is the user's is read-only.
  const account = text(entries.find((entry) => entry.primary === true)?.id);
  return entries.map((entry) => {
    const primary = entry.primary === true;
    const dataOwner = text(entry.dataOwner);
    return {
      id: text(entry.id),
      name: text(entry.summaryOverride) || text(entry.summary) || text(entry.id),
      primary,
      owned: entry.accessRole === "owner" && (primary || (dataOwner !== "" && dataOwner === account)),
    };
  });
}

const RATE_LIMITS: ReadonlySet<string> = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"]);

function apiFailure(reply: GoogleReply): GoogleError {
  const { status } = reply;
  const reason = errorCode(object(list(object(object(reply.body).error).errors)[0]).reason);
  const failed = (kind: GoogleError["kind"], message: string) => new GoogleError(kind, message, status, reason);
  if (status === 410) return failed("gone", "Google no longer holds what was asked for");
  if (status === 404) return failed("not_found", "Google has no such calendar or event");
  if (status === 429 || (status === 403 && RATE_LIMITS.has(reason ?? ""))) return failed("rate_limited", "Google is rate limiting requests");
  if (status >= 500) return failed("unavailable", "Google is unavailable");
  return failed("refused", `Google refused the request (${status}${reason ? `, ${reason}` : ""})`);
}

/** What Hundredfold writes of an event. A linked event takes `summary`, `start` and `end` alone. */
export type GoogleEventWrite = Record<string, unknown>;

/** An event read whole, for turning it into a Todo (FR-063): the only read that asks for these. */
export interface GoogleEventDetail {
  description: string;
  attendees: string[];
}

export interface GoogleClientDeps {
  transport: GoogleTransport;
  /** A working access token; pass the one Google just refused to get another. */
  token(rejected?: string): Promise<string>;
  sleep: Sleep;
  /** Waits between tries of a read. Empty for one try. */
  delays?: readonly number[];
}

type Method = "GET" | "POST" | "PATCH" | "DELETE";

export class GoogleCalendarClient {
  constructor(private readonly deps: GoogleClientDeps) {}

  private async request(method: Method, url: URL, body: unknown, token: string, etag?: string): Promise<GoogleReply> {
    return send(this.deps.transport, url.href, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { "content-type": "application/json" } : {}),
        ...(etag ? { "if-match": etag } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  /**
   * One call, tried again after each wait while the trouble looks passing. The token is fetched outside those
   * tries: renewing one has its own, and the two must not multiply.
   */
  private async call(method: Method, url: URL, body: unknown, delays: readonly number[] | undefined, etag?: string): Promise<Obj> {
    const attempt = (token: string) => withBackoff(async () => {
      const reply = await this.request(method, url, body, token, etag);
      if (reply.status >= 200 && reply.status < 300) return object(reply.body);
      throw apiFailure(reply);
    }, this.deps.sleep, delays);
    const token = await this.deps.token();
    try {
      return await attempt(token);
    } catch (err) {
      if (!(err instanceof GoogleError && err.status === 401)) throw err;
      return attempt(await this.deps.token(token));
    }
  }

  /** Every page of a listing, and the sync token the last one carries. */
  private async pages(base: URL): Promise<{ items: unknown[]; nextSyncToken: string }> {
    const items: unknown[] = [];
    const url = new URL(base);
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.call("GET", url, undefined, this.deps.delays);
      items.push(...list(body.items));
      const next = text(body.nextPageToken);
      if (!next) return { items, nextSyncToken: text(body.nextSyncToken) };
      url.searchParams.set("pageToken", next);
    }
    throw new GoogleError("invalid_response", "Google sent more pages than a calendar can hold");
  }

  async listCalendars(): Promise<GoogleCalendar[]> {
    return toCalendars((await this.pages(new URL(`${API}/users/me/calendarList?maxResults=250`))).items);
  }

  /** Make the calendar Hundredfold writes to. Tried once: a second try could make a second calendar. */
  async createCalendar(summary: string, timeZone?: string): Promise<{ id: string }> {
    const body = await this.call("POST", new URL(`${API}/calendars`), { summary, ...(timeZone ? { timeZone } : {}) }, []);
    const id = text(body.id);
    if (!id) throw new GoogleError("invalid_response", "Google did not say which calendar it made");
    return { id };
  }

  private eventUrl(calendarId: string, eventId?: string): URL {
    const events = `${API}/calendars/${encodeURIComponent(calendarId)}/events`;
    // Nobody is told of a change: Hundredfold never invites (FR-064).
    return new URL(`${eventId ? `${events}/${encodeURIComponent(eventId)}` : events}?sendUpdates=none`);
  }

  /** Add an event under an id of our choosing, so a try repeated cannot make a second one. */
  async insertEvent(calendarId: string, event: GoogleEventWrite & { id: string }): Promise<void> {
    await this.call("POST", this.eventUrl(calendarId), event, this.deps.delays);
  }

  /** Change the fields given. With `etag`, only if Google still holds that version of the event. */
  async patchEvent(calendarId: string, eventId: string, fields: GoogleEventWrite, etag?: string): Promise<void> {
    await this.call("PATCH", this.eventUrl(calendarId, eventId), fields, this.deps.delays, etag);
  }

  /** An event already gone is as removed as asked. */
  async deleteEvent(calendarId: string, eventId: string): Promise<void> {
    await this.ignoringMissing(() => this.call("DELETE", this.eventUrl(calendarId, eventId), undefined, this.deps.delays));
  }

  async deleteCalendar(calendarId: string): Promise<void> {
    const url = new URL(`${API}/calendars/${encodeURIComponent(calendarId)}`);
    await this.ignoringMissing(() => this.call("DELETE", url, undefined, this.deps.delays));
  }

  private async ignoringMissing(remove: () => Promise<unknown>): Promise<void> {
    try {
      await remove();
    } catch (err) {
      if (!(err instanceof GoogleError && (err.kind === "not_found" || err.kind === "gone"))) throw err;
    }
  }

  async eventDetail(calendarId: string, eventId: string): Promise<GoogleEventDetail> {
    const url = this.eventUrl(calendarId, eventId);
    url.search = new URLSearchParams({ fields: "description,attendees(email,displayName,self)" }).toString();
    const body = await this.call("GET", url, undefined, this.deps.delays);
    const attendees = list(body.attendees).map(object).filter((attendee) => attendee.self !== true)
      .map((attendee) => text(attendee.displayName) || text(attendee.email)).filter(Boolean);
    return { description: text(body.description), attendees };
  }

  private async readEvents(calendarId: string, from: { syncToken: string } | { timeMin: string }): Promise<EventRead> {
    const url = new URL(`${API}/calendars/${encodeURIComponent(calendarId)}/events`);
    url.search = new URLSearchParams({
      singleEvents: "true", showDeleted: "true", maxResults: "2500", fields: EVENT_FIELDS, ...from,
    }).toString();
    const { items, nextSyncToken } = await this.pages(url);
    if (!nextSyncToken) throw new GoogleError("invalid_response", "Google sent no sync token");
    return { events: items.map(toEvent).filter((event) => event !== undefined), nextSyncToken, full: "timeMin" in from };
  }

  /**
   * What changed on a calendar since `syncToken`. Without one, or once Google has dropped it (410), everything
   * from `timeMin` on, marked `full`.
   */
  async listEvents(calendarId: string, options: { syncToken?: string; timeMin: string }): Promise<EventRead> {
    if (options.syncToken) {
      try {
        return await this.readEvents(calendarId, { syncToken: options.syncToken });
      } catch (err) {
        if (!(err instanceof GoogleError && err.kind === "gone")) throw err;
      }
    }
    return this.readEvents(calendarId, { timeMin: options.timeMin });
  }
}
