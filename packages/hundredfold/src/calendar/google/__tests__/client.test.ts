import { beforeEach, describe, expect, it } from "vitest";
import { GoogleError } from "../http.js";
import { EVENT_FIELDS, GoogleCalendarClient, isEditable, type GoogleLiveEvent } from "../client.js";
import { FakeGoogle, calendarList } from "./fake-google.js";

let google: FakeGoogle;
let slept: number[];
let issued: Array<string | undefined>;
let client: GoogleCalendarClient;

beforeEach(() => {
  google = new FakeGoogle();
  slept = [];
  issued = [];
  client = new GoogleCalendarClient({
    transport: google.transport,
    sleep: async (ms) => void slept.push(ms),
    token: async (rejected) => {
      issued.push(rejected);
      return rejected ? "second" : "first";
    },
  });
});

const timed = (id: string, more: Record<string, unknown> = {}) => ({
  id, status: "confirmed", summary: `Event ${id}`, etag: `"${id}"`, updated: "2026-03-01T10:00:00.000Z",
  start: { dateTime: "2026-03-02T09:00:00+00:00" }, end: { dateTime: "2026-03-02T10:00:00+00:00" }, ...more,
});
const events = (items: unknown[], more: Record<string, unknown> = { nextSyncToken: "sync-2" }) => ({ body: { items, ...more } });
const read = async (items: unknown[]) => {
  google.handler = () => events(items);
  return (await client.listEvents("primary", { timeMin: "2026-03-01T00:00:00Z" })).events;
};
const live = async (item: Record<string, unknown>) => (await read([item]))[0] as GoogleLiveEvent;

describe("the calendar list", () => {
  it("says which calendars are the user's own, from the list", async () => {
    google.handler = () => ({
      body: {
        items: [
          ...calendarList().items,
          { id: "mine@group.example.com", summary: "Side", summaryOverride: "Renamed", accessRole: "owner", dataOwner: "owner@example.com" },
          { id: "old@group.example.com", summary: "No data owner", accessRole: "owner" },
          // A colleague's own calendar, shared with every right: not primary here, and naming no data owner.
          { id: "other@example.com", summary: "Colleague", accessRole: "owner" },
          { id: "theirs@group.example.com", summary: "Shared with all rights", accessRole: "owner", dataOwner: "other@example.com" },
          { id: "reader@example.com", accessRole: "reader" },
        ],
      },
    });
    const calendars = await client.listCalendars();
    expect(calendars.map((calendar) => [calendar.name, calendar.owned])).toEqual([
      ["owner@example.com", true], ["Team", false], ["Renamed", true], ["No data owner", false], ["Colleague", false], ["Shared with all rights", false],
      ["reader@example.com", false],
    ]);
    expect(calendars[0].primary).toBe(true);
    expect(google.calls[0].authorization).toBe("Bearer first");
  });

  it("owns nothing but a primary calendar when the list names no account", async () => {
    google.handler = () => ({ body: { items: [{ id: "a@group.example.com", accessRole: "owner" }] } });
    expect((await client.listCalendars()).map((calendar) => calendar.owned)).toEqual([false]);
  });

  it("follows pages", async () => {
    google.handler = (call) => (call.url.searchParams.get("pageToken") === "p2"
      ? { body: { items: [{ id: "b" }] } }
      : { body: { items: [{ id: "a" }], nextPageToken: "p2" } });
    expect((await client.listCalendars()).map((calendar) => calendar.id)).toEqual(["a", "b"]);
  });

  it("gives up on a listing that never ends", async () => {
    google.handler = () => ({ body: { items: [], nextPageToken: "again" } });
    await expect(client.listCalendars()).rejects.toMatchObject({ kind: "invalid_response" });
    expect(google.calls).toHaveLength(200);
  });
});

describe("making the dedicated calendar", () => {
  it("posts its name and zone, and returns its id", async () => {
    google.handler = () => ({ body: { id: "made@group.example.com" } });
    await expect(client.createCalendar("Hundredfold", "Europe/London")).resolves.toEqual({ id: "made@group.example.com" });
    expect(google.calls[0]).toMatchObject({ method: "POST", json: { summary: "Hundredfold", timeZone: "Europe/London" } });
  });

  it("is tried once, so a lost reply cannot make two", async () => {
    google.handler = () => "unreachable";
    await expect(client.createCalendar("Hundredfold")).rejects.toMatchObject({ kind: "unreachable" });
    expect(google.calls).toHaveLength(1);
  });
});

describe("reading events", () => {
  it("reads everything from a time on first, without descriptions or who is invited", async () => {
    google.handler = () => events([timed("a")]);
    const result = await client.listEvents("team#1@group.example.com", { timeMin: "2026-03-01T00:00:00Z" });
    expect(result).toMatchObject({ full: true, nextSyncToken: "sync-2" });
    const [{ url }] = google.calls;
    expect(url.pathname).toBe("/calendar/v3/calendars/team%231%40group.example.com/events");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      singleEvents: "true", showDeleted: "true", maxResults: "2500", fields: EVENT_FIELDS, timeMin: "2026-03-01T00:00:00Z",
    });
    expect(EVENT_FIELDS).not.toMatch(/description|email|displayName/);
  });

  it("reads only the changes with a sync token, over pages", async () => {
    google.handler = (call) => (call.url.searchParams.get("pageToken")
      ? events([{ id: "gone", status: "cancelled" }])
      : events([timed("a")], { nextPageToken: "p2" }));
    const result = await client.listEvents("primary", { syncToken: "sync-1", timeMin: "2026-03-01T00:00:00Z" });
    expect(result.full).toBe(false);
    expect(result.events.map((event) => [event.id, event.cancelled])).toEqual([["a", false], ["gone", true]]);
    for (const { url } of google.calls) {
      expect(url.searchParams.get("syncToken")).toBe("sync-1");
      expect(url.searchParams.has("timeMin")).toBe(false);
    }
  });

  it("reads everything again when Google has dropped the sync token", async () => {
    google.handler = (call) => (call.url.searchParams.has("syncToken") ? { status: 410 } : events([timed("a")]));
    const result = await client.listEvents("primary", { syncToken: "old", timeMin: "2026-03-01T00:00:00Z" });
    expect(result).toMatchObject({ full: true, nextSyncToken: "sync-2" });
    expect(google.calls.map((call) => call.url.searchParams.has("syncToken"))).toEqual([true, false]);
  });

  it("does not read everything again for any other failure", async () => {
    google.handler = () => ({ status: 404 });
    await expect(client.listEvents("primary", { syncToken: "t", timeMin: "x" })).rejects.toMatchObject({ kind: "not_found" });
    expect(google.calls).toHaveLength(1);
  });

  it("refuses a reply with no sync token", async () => {
    google.handler = () => events([], {});
    await expect(client.listEvents("primary", { timeMin: "x" })).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("reads times, all-day dates and the private marker", async () => {
    await expect(live(timed("a", { extendedProperties: { private: { hundredfoldId: "b1", n: 2 } } }))).resolves.toEqual({
      id: "a", cancelled: false, title: "Event a", start: "2026-03-02T09:00:00+00:00", end: "2026-03-02T10:00:00+00:00", allDay: false,
      busy: true, declined: false, organizerSelf: false, attendeeCount: 0, etag: '"a"', updated: "2026-03-01T10:00:00.000Z", private: { hundredfoldId: "b1" },
    });
    await expect(live({ id: "d", start: { date: "2026-03-02" }, end: { date: "2026-03-03" } })).resolves
      .toMatchObject({ allDay: true, start: "2026-03-02", end: "2026-03-03", title: "" });
  });

  it("skips what has no id or no times", async () => {
    await expect(read([{ summary: "no id" }, { id: "no-times" }, timed("a")])).resolves.toMatchObject([{ id: "a" }]);
  });

  it.each<[string, Record<string, unknown>, boolean]>([
    ["an ordinary event", {}, true],
    ["one marked free", { transparency: "transparent" }, false],
    ["one the user declined", { attendees: [{ self: true, responseStatus: "declined" }] }, false],
    ["one someone else declined", { attendees: [{ responseStatus: "declined" }] }, true],
  ])("counts %s as busy or not", async (_name, more, busy) => {
    await expect(live(timed("a", more))).resolves.toMatchObject({ busy });
  });

  it.each<[string, Record<string, unknown>, boolean, boolean]>([
    ["one the user organises alone", { organizer: { self: true } }, true, true],
    ["one where only the user attends", { organizer: { self: true }, attendees: [{ self: true }] }, true, true],
    ["one with a guest", { organizer: { self: true }, attendees: [{ self: true }, {}] }, true, false],
    ["one with a guest list cut short", { organizer: { self: true }, attendeesOmitted: true }, true, false],
    ["one somebody else organises", { organizer: {} }, true, false],
    ["one on a calendar the user does not own", { organizer: { self: true } }, false, false],
  ])("lets Hundredfold edit %s or not", async (_name, more, owned, editable) => {
    expect(isEditable(await live(timed("a", more)), { owned })).toBe(editable);
  });
});

describe("when Google refuses", () => {
  it("asks again with a new token after a 401, once", async () => {
    google.handler = (call) => (call.authorization === "Bearer first" ? { status: 401 } : undefined);
    await expect(client.listCalendars()).resolves.toHaveLength(2);
    expect(issued).toEqual([undefined, "first"]);
    google.handler = () => ({ status: 401 });
    google.calls.length = 0;
    await expect(client.listCalendars()).rejects.toMatchObject({ kind: "refused", status: 401 });
    expect(google.calls).toHaveLength(2);
  });

  it.each<[string, number, string | undefined, string]>([
    ["rate limit", 429, undefined, "rate_limited"],
    ["rate limit told as 403", 403, "userRateLimitExceeded", "rate_limited"],
    ["outage", 502, undefined, "unavailable"],
  ])("waits and tries a read again on a %s", async (_name, status, reason, kind) => {
    google.handler = () => ({ status, body: { error: { errors: [{ reason }] } } });
    await expect(client.listCalendars()).rejects.toMatchObject({ kind, status });
    expect(slept).toEqual([1_000, 2_000, 4_000]);
    expect(google.calls).toHaveLength(4);
  });

  it("does not repeat a token that could not be had", async () => {
    let asked = 0;
    const stuck = new GoogleCalendarClient({
      transport: google.transport,
      sleep: async (ms) => void slept.push(ms),
      token: async () => {
        asked++;
        throw new GoogleError("unreachable", "Google could not be reached");
      },
    });
    await expect(stuck.listCalendars()).rejects.toMatchObject({ kind: "unreachable" });
    expect([asked, slept.length, google.calls.length]).toEqual([1, 0, 0]);
  });

  it("does not try again when it is forbidden", async () => {
    google.handler = () => ({ status: 403, body: { error: { errors: [{ reason: "forbiddenForNonOrganizer" }] } } });
    await expect(client.listCalendars()).rejects.toMatchObject({ kind: "refused", reason: "forbiddenForNonOrganizer" });
    expect(google.calls).toHaveLength(1);
  });

  it("repeats only Google's own error codes", async () => {
    google.handler = () => ({ status: 400, body: { error: { errors: [{ reason: "ya29.not-a-code" }], message: "ya29.not-a-code" } } });
    const error = await client.listCalendars().catch((err: Error) => err);
    expect(JSON.stringify([String(error), error])).not.toContain("ya29");
  });
});
