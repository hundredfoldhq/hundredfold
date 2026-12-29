import { allScopes, type FakeCall, type FakeReply } from "./fake-google.js";

/**
 * A Google Calendar that remembers: calendars, events, etags and sync tokens, answering the calls the sync makes.
 * Plug its `handler` into a FakeGoogle. `user*` methods are what a person does in Google.
 */

interface Stored {
  id: string;
  body: Record<string, unknown>;
  status: "confirmed" | "cancelled";
  /** The change counter when last written: what a sync token is compared with. */
  seq: number;
  updated: string;
}

interface Calendar {
  id: string;
  summary: string;
  accessRole: string;
  primary?: boolean;
  events: Map<string, Stored>;
}

export const PRIMARY = "owner@example.com";

export class FakeCalendar {
  readonly calendars = new Map<string, Calendar>();
  private seq = 0;
  /** Sync tokens at or below this are refused with 410. */
  expiredBefore = 0;
  private made = 0;
  /** What `updated` an event written now carries; a test moves it to order two sides' changes. */
  clock: () => Date = () => new Date();

  constructor() {
    this.addCalendar(PRIMARY, "Primary", "owner", true);
  }

  addCalendar(id: string, summary: string, accessRole = "owner", primary = false): void {
    this.calendars.set(id, { id, summary, accessRole, primary, events: new Map() });
  }

  private calendar(id: string): Calendar {
    const found = this.calendars.get(id);
    if (!found) throw new Error(`no calendar ${id}`);
    return found;
  }

  private touch(event: Stored): void {
    event.seq = ++this.seq;
    event.updated = this.clock().toISOString();
  }

  /* ── What a person does in Google ─────────────────────────────────────────── */

  userAdds(calendarId: string, id: string, fields: Record<string, unknown>): void {
    const event: Stored = { id, body: { ...fields }, status: "confirmed", seq: 0, updated: "" };
    this.calendar(calendarId).events.set(id, event);
    this.touch(event);
  }

  userEdits(calendarId: string, id: string, fields: Record<string, unknown>): void {
    const event = this.calendar(calendarId).events.get(id)!;
    Object.assign(event.body, fields);
    event.status = "confirmed";
    this.touch(event);
  }

  userDeletes(calendarId: string, id: string): void {
    const event = this.calendar(calendarId).events.get(id)!;
    event.status = "cancelled";
    this.touch(event);
  }

  /* ── What the tests look at ──────────────────────────────────────────────── */

  dedicatedId(): string {
    return [...this.calendars.values()].find((calendar) => calendar.summary === "Hundredfold")!.id;
  }

  /** The events standing on a calendar, as their stored bodies. */
  standing(calendarId: string): Array<Record<string, unknown> & { id: string }> {
    return [...this.calendar(calendarId).events.values()].filter((event) => event.status === "confirmed")
      .map((event) => ({ id: event.id, ...event.body }));
  }

  own(): Array<Record<string, unknown> & { id: string }> {
    return this.standing(this.dedicatedId());
  }

  /* ── The API ─────────────────────────────────────────────────────────────── */

  private view(event: Stored): Record<string, unknown> {
    if (event.status === "cancelled") return { id: event.id, status: "cancelled" };
    return { id: event.id, status: "confirmed", etag: `"${event.seq}"`, updated: event.updated, ...event.body };
  }

  private list(calendar: Calendar, url: URL): FakeReply {
    const token = url.searchParams.get("syncToken");
    const since = token ? Number(token.slice(1)) : -1;
    if (token && since < this.expiredBefore) return { status: 410 };
    const items = [...calendar.events.values()].filter((event) => event.seq > since)
      .filter((event) => token || url.searchParams.get("showDeleted") === "true" || event.status !== "cancelled")
      .map((event) => this.view(event));
    return { body: { items, nextSyncToken: `s${this.seq}` } };
  }

  /** Nulls clear a field, as Google's patch reads them. */
  private static applied(body: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
    const next: Record<string, unknown> = { ...body };
    for (const [key, value] of Object.entries(patch)) {
      if (key === "status") continue;
      const isTime = key === "start" || key === "end";
      next[key] = isTime ? Object.fromEntries(Object.entries(value as object).filter(([, v]) => v !== null)) : value;
    }
    return next;
  }

  private eventCall(calendar: Calendar, call: FakeCall, eventId: string | undefined): FakeReply {
    if (call.method === "GET") return eventId ? { body: this.view(calendar.events.get(eventId)!) } : this.list(calendar, call.url);
    const json = call.json as Record<string, unknown>;
    if (call.method === "POST") {
      const { id, status: _status, ...body } = json as { id: string; status?: string };
      if (calendar.events.has(id)) return { status: 409, body: { error: { errors: [{ reason: "duplicate" }] } } };
      this.userAdds(calendar.id, id, FakeCalendar.applied({}, body));
      return { body: { id } };
    }
    const event = calendar.events.get(eventId!);
    if (!event) return { status: 404 };
    if (call.method === "DELETE") {
      if (event.status === "cancelled") return { status: 410 };
      this.userDeletes(calendar.id, event.id);
      return { status: 204 };
    }
    const etag = new Headers(call.init.headers).get("if-match");
    if (etag && etag !== `"${event.seq}"`) return { status: 412 };
    event.body = FakeCalendar.applied(event.body, json);
    if (json.status === "confirmed") event.status = "confirmed";
    this.touch(event);
    return { body: this.view(event) };
  }

  private calendarCall(call: FakeCall, id: string | undefined): FakeReply {
    if (call.method === "POST") {
      const made = `made-${++this.made}@group.calendar.google.com`;
      this.addCalendar(made, (call.json as { summary: string }).summary);
      return { body: { id: made } };
    }
    return this.calendars.delete(id!) ? { status: 204 } : { status: 404 };
  }

  private calendarList(): FakeReply {
    const items = [...this.calendars.values()].map(({ id, summary, accessRole, primary }) =>
      ({ id, summary, accessRole, primary, ...(accessRole === "owner" && !primary ? { dataOwner: PRIMARY } : {}) }));
    return { body: { items } };
  }

  readonly handler = async (call: FakeCall): Promise<FakeReply> => {
    if (call.url.hostname === "oauth2.googleapis.com") {
      return { body: { access_token: "SECRET-access", refresh_token: "SECRET-refresh", expires_in: 3600, scope: await allScopes() } };
    }
    const parts = call.url.pathname.split("/").slice(3).map(decodeURIComponent);
    if (parts[0] === "users") return this.calendarList();
    const [, calendarId, events, eventId] = parts;
    if (!events) return this.calendarCall(call, calendarId);
    const calendar = this.calendars.get(calendarId!);
    if (!calendar) return { status: 404, body: { error: { errors: [{ reason: "notFound" }] } } };
    return this.eventCall(calendar, call, eventId);
  };
}
