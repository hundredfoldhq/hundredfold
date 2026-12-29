import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  at, call, choose, connect, expectStatus, freshGoogle, later, MONDAY, OWNER, planned, PRIMARY, readCalendar, settle,
  holdFirst, startSync, stopSync, timed, toolHeaders, WORK, writes, type SyncHarness,
} from "./sync-harness.js";

/** Connection life: settings, failures, disconnecting, another account, and who may see an event's title. */

let h: SyncHarness;
beforeAll(async () => {
  h = await startSync();
});
afterAll(stopSync);
beforeEach(freshGoogle);

const status = () => expectStatus(call("GET", "/api/calendar/google/status"), 200);
const patch = (body: Record<string, unknown>) => call("PATCH", "/api/calendar/google", body);
const disconnect = (deleteCalendar: unknown) => call("POST", "/api/calendar/google/disconnect", { deleteCalendar });
const count = (table: string) => h.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
const tokenFiles = async () => {
  const { tokenFilePath } = await import("../token-files.js");
  return fs.existsSync(tokenFilePath(process.env.HUNDREDFOLD_HOME!, OWNER));
};

/** A read meeting turned into a Todo, so there is an event, a link and a written calendar. */
async function inUse(): Promise<string> {
  h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call"));
  await choose({ id: WORK });
  const url = `/api/calendar/events/${encodeURIComponent(WORK)}/m1/todo`;
  const { todoId } = await expectStatus(call("POST", url, {}), 201);
  await planned("Write report", { estimateMin: 60 });
  await settle();
  await h.sync();
  return todoId;
}

describe("settings", () => {
  it("keeps Google's names for the chosen calendars, and refuses Hundredfold's own", async () => {
    const reply = await expectStatus(patch({ readCalendars: [{ id: WORK, ignore: true }], hideTitles: true }), 200);
    expect(reply).toMatchObject({ readCalendars: [{ id: WORK, name: "Work", ignore: true }], hideTitles: true });
    await h.sync();
    expect((await patch({ readCalendars: [{ id: h.google.dedicatedId() }] })).status).toBe(400);
    for (const bad of [{ readCalendars: [{ id: "nope" }] }, { readCalendars: WORK }, { hideTitles: "yes" }, { colour: 1 }, {}]) {
      expect((await patch(bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("drops the events of a calendar no longer read", async () => {
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call"));
    await choose({ id: WORK });
    expect(count("calendar_external_events")).toBe(1);
    await choose();
    expect(count("calendar_external_events")).toBe(0);
    await choose({ id: WORK });
    expect(count("calendar_external_events")).toBe(1);
  });

  it("drops a chosen calendar that is gone from Google", async () => {
    await choose({ id: WORK });
    h.google.calendars.delete(WORK);
    await h.sync();
    expect(await status()).toMatchObject({ status: "ok", readCalendars: [] });
  });

  it("is a person's alone, and needs a connection", async () => {
    const identity = await import("../../../mcp/identity.js");
    const session = h.registry.createSession({ engine: "codex", source: "web", sourceRef: "web:s", employee: "route-worker" } as never);
    const tool = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: session.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
    };
    for (const [method, url, body] of [
      ["PATCH", "/api/calendar/google", { hideTitles: true }],
      ["POST", "/api/calendar/google/sync", { owner: OWNER }],
      ["POST", "/api/calendar/google/disconnect", { deleteCalendar: true }],
    ] as const) {
      expect((await call(method, url, body, tool)).body.code, url).toBe("calendar_owner_forbidden");
    }
    await expectStatus(disconnect(false), 200);
    expect((await patch({ hideTitles: true })).body.code).toBe("google_not_connected");
    expect((await call("POST", "/api/calendar/google/sync", {})).body.code).toBe("google_not_connected");
  });
});

describe("when Google fails", () => {
  it("says why, backs off, tells the owner once after five in a row, and recovers", async () => {
    const usual = h.fake.handler;
    h.fake.handler = (sent) => (sent.url.hostname === "www.googleapis.com" ? { status: 500 } : usual(sent));
    await h.sync();
    expect(await status()).toMatchObject({ status: "error", lastError: "Google is unavailable" });
    expect((await readCalendar()).sync).toMatchObject({ connected: true, status: "error" });
    for (let again = 2; again <= 4; again++) await h.sync();
    await settle();
    expect(h.told).toEqual([]);
    await h.sync();
    await h.sync();
    await settle();
    expect(h.told).toEqual(["Google sync is failing: Google is unavailable"]);
    h.fake.handler = usual;
    await h.sync();
    expect(await status()).toMatchObject({ status: "ok", lastError: null });
  });

  it("is heard each time, once what happened can be read, by whoever follows its status", async () => {
    const heard: unknown[] = [];
    const statusNow = () => h.db.prepare("SELECT status FROM calendar_connections WHERE owner = ?").pluck().get(OWNER);
    const stop = h.services().sync.onSynced((owner) => heard.push([owner, statusNow()]));
    const usual = h.fake.handler;
    h.fake.handler = (sent) => (sent.url.hostname === "www.googleapis.com" ? { status: 500 } : usual(sent));
    await h.sync();
    h.fake.handler = usual;
    await h.sync();
    stop();
    expect(heard).toEqual([[OWNER, "error"], [OWNER, "ok"]]);
  });

  it("keeps scheduling on what it last read, and writes its own events once Google is back", async () => {
    h.google.userAdds(WORK, "m1", timed(MONDAY, "09:00", "10:00", "Standup"));
    await choose({ id: WORK });
    const usual = h.fake.handler;
    h.fake.handler = () => "unreachable" as never;
    const id = await planned("Write report", { estimateMin: 60 });
    await settle();
    await h.sync();
    const view = await readCalendar();
    expect(view.blocks).toEqual([expect.objectContaining({ todoId: id, start: at(MONDAY, "10:10") })]);
    h.fake.handler = usual;
    await h.sync();
    expect(h.google.own()).toHaveLength(1);
  });

  it("does nothing while the calendar is off", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    const before = h.fake.calls.length;
    await h.sync();
    expect(h.fake.calls.length).toBe(before);
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
  });
});

describe("disconnecting", () => {
  it("deletes the calendar it wrote when asked, revokes the grant and forgets the account", async () => {
    const id = await inUse();
    const dedicated = h.google.dedicatedId();
    await expectStatus(disconnect(true), 200);
    expect(h.google.calendars.has(dedicated)).toBe(false);
    expect(h.google.standing(WORK)).toHaveLength(1);
    expect(h.fake.calls.some((sent) => sent.url.pathname === "/revoke")).toBe(true);
    for (const table of ["calendar_connections", "calendar_external_events", "calendar_google_events"]) {
      expect(count(table), table).toBe(0);
    }
    expect(await tokenFiles()).toBe(false);
    const schedule = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
    expect(schedule.fixedStart).toBe(at(MONDAY, "11:00"));
    await expectStatus(disconnect(true), 200);
  });

  it("leaves the calendar when not asked to delete it", async () => {
    await inUse();
    const dedicated = h.google.dedicatedId();
    await expectStatus(disconnect(false), 200);
    expect(h.google.calendars.has(dedicated)).toBe(true);
    expect((await disconnect("yes")).status).toBe(400);
  });

  it("stays connected when the calendar asked to go cannot be deleted", async () => {
    await inUse();
    const usual = h.fake.handler;
    h.fake.handler = (sent) => (sent.method === "DELETE" ? { status: 500 } : usual(sent));
    const reply = await disconnect(true);
    expect([reply.status, reply.body.code]).toEqual([502, "google_unreachable"]);
    expect(count("calendar_connections")).toBe(1);
    expect(await tokenFiles()).toBe(true);
  });
});

describe("connecting again", () => {
  it("keeps the calendar, events and links for the same account", async () => {
    await inUse();
    const dedicated = h.google.dedicatedId();
    const links = count("calendar_google_events");
    const before = h.fake.calls.length;
    await connect();
    expect(count("calendar_google_events")).toBe(links);
    expect(h.google.dedicatedId()).toBe(dedicated);
    expect(writes(before)).toEqual([]);
  });

  it("forgets the old account's events and Todo links for another account", async () => {
    const id = await inUse();
    await later();
    await connect("other@example.com");
    expect(count("calendar_external_events")).toBe(0);
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_google_events WHERE kind = 'link'").pluck().get()).toBe(0);
    expect(await status()).toMatchObject({ account: "other@example.com", readCalendars: [] });
    expect(h.db.prepare("SELECT COUNT(*) FROM work_items WHERE id = ?").pluck().get(id)).toBe(1);
    expect(PRIMARY).not.toBe("other@example.com");
  });
});

describe("changing account while a sync is at Google", () => {
  const links = () => h.db.prepare("SELECT COUNT(*) FROM calendar_google_events WHERE kind = 'link'").pluck().get();
  const account = () => h.db.prepare("SELECT account FROM calendar_connections").pluck().get();

  it("waits for the sync to finish, then forgets the old account", async () => {
    await inUse();
    const held = holdFirst((sent) => sent.url.pathname.endsWith("/calendarList"));
    const running = h.sync();
    await held.reached;
    let connected = false;
    const swapping = connect("other@example.com").then(() => { connected = true; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([connected, account()]).toEqual([false, PRIMARY]);
    held.release();
    await Promise.all([running, swapping]);
    expect(account()).toBe("other@example.com");
    expect([count("calendar_external_events"), links()]).toEqual([0, 0]);
  });

  it("writes no Todo or row of an account swapped while Google was answering", async () => {
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Prepare slides #todo"));
    await choose({ id: WORK });
    const held = holdFirst((sent) => sent.method === "GET" && sent.url.pathname.endsWith("/events/m1"));
    await expectStatus(patch({ todoRules: { titleTag: "#todo" } }), 200);
    await held.reached;
    // Past the queue on purpose: the guard on each write is what stands if anything ever swaps an account beside it.
    const { saveConnection } = await import("../connections.js");
    saveConnection(h.db, OWNER, "other@example.com");
    held.release();
    await h.sync();
    expect(h.db.prepare("SELECT COUNT(*) FROM work_items WHERE title = 'Prepare slides #todo'").pluck().get()).toBe(0);
    expect([count("calendar_external_events"), links()]).toEqual([0, 0]);
  });
});

describe("who may read an event's title", () => {
  const external = async (headers: Record<string, string> = {}) =>
    (await expectStatus(call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-10`, undefined, headers), 200)).external;

  beforeEach(async () => {
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Doctor"));
    await choose({ id: WORK });
  });

  it("gives the owner and a session acting for them everything", async () => {
    expect(await external()).toEqual([expect.objectContaining({ title: "Doctor", calendarId: WORK, eventId: "m1" })]);
    expect((await external(await toolHeaders(OWNER)))[0].title).toBe("Doctor");
  });

  it("gives another session the times alone, and no say over the event", async () => {
    const headers = await toolHeaders();
    const [event] = await external(headers);
    expect(Object.keys(event).sort()).toEqual(["allDay", "busy", "editable", "end", "id", "ignored", "start"]);
    expect(JSON.stringify(event)).not.toContain(WORK);
    const url = `/api/calendar/events/${encodeURIComponent(WORK)}/m1`;
    for (const [method, path, body] of [["POST", `${url}/todo`, {}], ["PATCH", url, { ignored: true }]] as const) {
      expect((await call(method, `${path}?owner=@operator`, { ...body, owner: OWNER }, headers)).status, method).toBe(403);
    }
  });

  it("gives an agent granted on the owner's personal board the titles", async () => {
    h.db.prepare("INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES ('mine', 1, '@operator', '@operator', 'x')").run();
    h.db.prepare("INSERT INTO board_employee_grants (department, employee, granted_by, granted_at) VALUES ('mine', 'route-worker', '@operator', 'x')").run();
    expect((await external(await toolHeaders()))[0].title).toBe("Doctor");
    h.db.prepare("DELETE FROM board_employee_grants").run();
  });
});
