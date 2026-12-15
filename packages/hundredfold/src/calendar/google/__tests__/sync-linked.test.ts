import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  at, call, choose, comments, conflicts, expectOnlyMarkedWrites, expectStatus, freshGoogle, later, MONDAY, readCalendar,
  schedule, settle, startSync, stopSync, timed, toolHeaders, WORK, writes, type SyncHarness,
} from "./sync-harness.js";

/** FR-064: external events turned into Todos, by hand and by rule, and FR-069. */

let h: SyncHarness;
beforeAll(async () => {
  h = await startSync();
});
afterAll(stopSync);
beforeEach(freshGoogle);
afterEach(() => expectOnlyMarkedWrites());

const eventUrl = (eventId: string) => `/api/calendar/events/${encodeURIComponent(WORK)}/${eventId}`;
const theirs = (id: string) => h.google.standing(WORK).find((event) => event.id === id)!;
const titleOf = async (id: string): Promise<string> => (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem.title;
const scheduleOf = async (id: string) => expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
const rename = async (id: string, title: string) => {
  const { workItem } = await expectStatus(call("GET", `/api/work-items/${id}`), 200);
  await expectStatus(call("PATCH", `/api/work-items/${id}`, { title, expectedVersion: workItem.version }), 200);
};

/** An event on the work calendar, read and made a Todo. */
async function linked(extra: Record<string, unknown> = {}): Promise<string> {
  h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call", extra));
  await choose({ id: WORK });
  const { todoId } = await expectStatus(call("POST", `${eventUrl("m1")}/todo`, {}), 201);
  await settle();
  await h.sync();
  return todoId;
}

const GUESTS = { description: "Agenda attached", attendees: [{ self: true }, { email: "guest@example.com" }] };
const moved = { start: { dateTime: at(MONDAY, "15:00") }, end: { dateTime: at(MONDAY, "15:30") } };

describe("turning an event into a Todo", () => {
  it("takes its title, time, description and guests, and writes no second event for its time", async () => {
    const id = await linked(GUESTS);
    const { workItem } = await expectStatus(call("GET", `/api/work-items/${id}`), 200);
    expect(workItem).toMatchObject({ title: "Client call", body: "Agenda attached\n\nInvited: guest@example.com" });
    expect(await scheduleOf(id)).toMatchObject({ owner: "@operator", fixedStart: at(MONDAY, "11:00"), fixedDurationMin: 60 });
    expect(h.db.prepare("SELECT auto_start FROM work_item_auto_start WHERE work_item_id = ?").pluck().get(id)).toBe(0);
    expect(h.google.own()).toEqual([]);
    const view = await readCalendar();
    expect(view.external).toEqual([expect.objectContaining({ title: "Client call", todoId: id, editable: false })]);
    // The meeting is the Todo's own time, so the two are no conflict.
    expect(view.atRisk).toEqual([]);
    expect((await expectStatus(call("POST", `${eventUrl("m1")}/todo`, {}), 201)).todoId).toBe(id);
  });

  it("is recorded as made by whoever did it: the operator, or the session that a hook's loop guard then follows", async () => {
    const { creatorOf } = await import("../../../board-hooks/actor.js");
    const { causeOfEvent } = await import("../../hooks/actor.js");
    const { getWorkItem, listWorkItemEvents } = await import("../../../work-items/store.js");
    const eventsOf = (id: string) => listWorkItemEvents(id);
    const created = (id: string) => creatorOf(eventsOf(id).find((event) => event.kind === "created")!, getWorkItem(id)!);
    expect(created(await linked())).toMatchObject({ kind: "operator" });
    h.google.userAdds(WORK, "m2", timed(MONDAY, "13:00", "14:00", "Review"));
    await h.sync();
    const headers = await toolHeaders("@operator");
    const { todoId } = await expectStatus(call("POST", `${eventUrl("m2")}/todo`, {}, headers), 201);
    const session = { kind: "employee", employee: "route-worker", sessionId: expect.any(String) };
    expect(created(todoId)).toMatchObject(session);
    // Its time is theirs too (FR-072), and nothing of it Google's.
    expect(eventsOf(todoId).filter((event) => event.kind === "metadata_edited").map(causeOfEvent)).toEqual([expect.objectContaining({ ...session, raw: "route-worker" })]);
  });

  it("refuses an all-day event, an event there is not and a board there is not", async () => {
    h.google.userAdds(WORK, "day", { summary: "Holiday", start: { date: MONDAY }, end: { date: "2027-01-05" } });
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call"));
    await choose({ id: WORK });
    expect((await call("POST", `${eventUrl("day")}/todo`, {})).body.code).toBe("calendar_event_all_day");
    expect((await call("POST", `${eventUrl("nope")}/todo`, {})).status).toBe(404);
    expect((await call("POST", `${eventUrl("m1")}/todo`, { board: "nowhere" }, { "content-length": "19" })).status).toBe(400);
  });
});

describe("an event the user may edit", () => {
  it("follows the Todo's time and title, sending those alone", async () => {
    const id = await linked();
    await later();
    await schedule(id, { fixedStart: at(MONDAY, "13:00"), fixedDurationMin: 45 });
    let before = h.fake.calls.length;
    await h.sync();
    expect(writes(before).map((sent) => sent.json)).toEqual([
      { start: { dateTime: at(MONDAY, "13:00") }, end: { dateTime: at(MONDAY, "13:45") } },
    ]);
    expect(writes(before)[0]!.init.headers).toHaveProperty("if-match");
    await later();
    await rename(id, "Client call, second round");
    before = h.fake.calls.length;
    await h.sync();
    expect(writes(before).map((sent) => sent.json)).toEqual([{ summary: "Client call, second round" }]);
    before = h.fake.calls.length;
    await h.sync();
    expect(writes(before)).toEqual([]);
  });

  it("moves the Todo when moved in Google", async () => {
    const id = await linked();
    await later();
    h.google.userEdits(WORK, "m1", { ...moved, summary: "Client call (moved)" });
    const before = h.fake.calls.length;
    await h.sync();
    expect(await titleOf(id)).toBe("Client call (moved)");
    expect(await scheduleOf(id)).toMatchObject({ fixedStart: at(MONDAY, "15:00"), fixedDurationMin: 30 });
    expect(writes(before).filter((sent) => sent.url.pathname.includes(encodeURIComponent(WORK)))).toEqual([]);
  });

  it.each(["google", "hundredfold"])("keeps the later of two changes (%s) and records the other", async (kept) => {
    const id = await linked();
    const inGoogle = async () => h.google.userEdits(WORK, "m1", moved);
    const here = () => schedule(id, { fixedStart: at(MONDAY, "16:00"), fixedDurationMin: 60 });
    await later();
    await (kept === "google" ? here() : inGoogle());
    await later();
    await (kept === "google" ? inGoogle() : here());
    await h.sync();
    const winner = at(MONDAY, kept === "google" ? "15:00" : "16:00");
    expect(await scheduleOf(id)).toMatchObject({ fixedStart: winner });
    expect(theirs("m1").start).toEqual({ dateTime: winner });
    expect(conflicts(id)).toEqual([expect.objectContaining({ field: "time", kept })]);
  });

  it("is not overwritten when it changes while the patch is on its way", async () => {
    const id = await linked();
    await later();
    await schedule(id, { fixedStart: at(MONDAY, "13:00"), fixedDurationMin: 60 });
    const usual = h.fake.handler;
    h.fake.handler = (sent) => (sent.method === "PATCH" ? { status: 412 } : usual(sent));
    await h.sync();
    expect(theirs("m1").start).toEqual({ dateTime: at(MONDAY, "11:00") });
    h.fake.handler = usual;
    await h.sync();
    expect(theirs("m1").start).toEqual({ dateTime: at(MONDAY, "13:00") });
  });

  it("is only unlinked, never removed, when the Todo's time is cleared or the Todo closed", async () => {
    const id = await linked();
    h.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(id);
    await h.sync();
    expect(h.google.standing(WORK)).toHaveLength(1);
    h.db.prepare("UPDATE work_items SET status = 'backlog' WHERE id = ?").run(id);
    await schedule(id, { fixedStart: null });
    await h.sync();
    expect(h.google.standing(WORK)).toHaveLength(1);
    expect((await readCalendar()).external[0]).not.toHaveProperty("todoId");
  });
});

describe("an event the user may not edit", () => {
  it("keeps its time read-only here and follows Google", async () => {
    const id = await linked(GUESTS);
    const current = await scheduleOf(id);
    const refused = await call("PATCH", `/api/work-items/${id}/schedule`,
      { expectedVersion: current.version, fixedStart: at(MONDAY, "13:00") });
    expect([refused.status, refused.body.code]).toEqual([409, "calendar_linked_event"]);
    h.google.userEdits(WORK, "m1", moved);
    await rename(id, "My notes on the call");
    const before = h.fake.calls.length;
    await h.sync();
    expect(await scheduleOf(id)).toMatchObject({ fixedStart: at(MONDAY, "15:00") });
    expect(await titleOf(id)).toBe("My notes on the call");
    expect(writes(before).filter((sent) => sent.url.pathname.includes(encodeURIComponent(WORK)))).toEqual([]);
  });

  it.each([
    ["deleted", () => h.google.userDeletes(WORK, "m1")],
    ["declined", () => h.google.userEdits(WORK, "m1", { attendees: [{ self: true, responseStatus: "declined" }] })],
  ])("leaves the Todo open, untimed, unlinked and flagged once %s", async (_how, remove) => {
    const id = await linked(GUESTS);
    remove();
    await h.sync();
    await h.sync();
    const { workItem } = await expectStatus(call("GET", `/api/work-items/${id}`), 200);
    expect(workItem.status).toBe("backlog");
    expect(await scheduleOf(id)).toMatchObject({ fixedStart: null });
    expect(comments(id)).toEqual([expect.stringContaining("deleted or declined")]);
    expect((await readCalendar()).external).toEqual([]);
  });
});

describe("unlinking and ignoring", () => {
  it("unlinks without touching the Todo or the event", async () => {
    const id = await linked();
    await expectStatus(call("DELETE", `${eventUrl("m1")}/todo`), 200);
    expect((await call("DELETE", `${eventUrl("m1")}/todo`)).status).toBe(404);
    h.google.userEdits(WORK, "m1", moved);
    await h.sync();
    expect(await scheduleOf(id)).toMatchObject({ fixedStart: at(MONDAY, "11:00") });
  });

  it("frees the time of an ignored event, and keeps it ignored after a change", async () => {
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call"));
    await choose({ id: WORK });
    await expectStatus(call("PATCH", eventUrl("m1"), { ignored: true }), 200);
    h.google.userEdits(WORK, "m1", { summary: "Renamed" });
    await h.sync();
    expect((await readCalendar()).external).toEqual([expect.objectContaining({ title: "Renamed", ignored: true })]);
    expect((await call("PATCH", eventUrl("m1"), { ignored: "yes" })).status).toBe(400);
  });
});

describe("Todo rules", () => {
  const todos = () => h.db.prepare("SELECT title FROM work_items WHERE status <> 'cancelled' ORDER BY title").pluck().all();
  const rules = (todoRules: Record<string, unknown>) => expectStatus(call("PATCH", "/api/calendar/google", { todoRules }), 200);

  it("makes a Todo once for each event with the tag, and not again after it is unlinked", async () => {
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Prepare slides #todo"));
    h.google.userAdds(WORK, "m2", timed(MONDAY, "13:00", "14:00", "Lunch"));
    h.google.userAdds(WORK, "far", timed("2027-03-01", "11:00", "12:00", "Later #todo"));
    await choose({ id: WORK });
    await rules({ titleTag: "#TODO" });
    await h.sync();
    await h.sync();
    expect(todos()).toEqual(["Prepare slides #todo"]);
    await expectStatus(call("DELETE", `${eventUrl("m1")}/todo`), 200);
    await h.sync();
    expect(todos()).toEqual(["Prepare slides #todo"]);
  });

  it("makes a Todo of every event on a chosen calendar", async () => {
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Standup"));
    await choose({ id: WORK });
    await rules({ calendars: [WORK] });
    await h.sync();
    expect(todos()).toEqual(["Standup"]);
  });

  // Todos outlive a test's calendar, so each is named by its id, or as the newest of its title.
  const boardOf = (id: string) => h.db.prepare("SELECT department FROM work_items WHERE id = ?").pluck().get(id);
  const newest = (title: string) =>
    h.db.prepare("SELECT id FROM work_items WHERE title = ? ORDER BY rowid DESC LIMIT 1").pluck().get(title) as string;
  const personalBoard = () => h.db.prepare("SELECT department FROM board_privacy WHERE personal_owner = '@operator'").pluck().get();

  it("puts a Todo made with no board named on the owner's personal board, by hand and by rule", async () => {
    const byHand = await linked(GUESTS);
    h.google.userAdds(WORK, "r1", timed(MONDAY, "13:00", "14:00", "Prepare slides #todo"));
    await rules({ titleTag: "#todo" });
    await h.sync();
    const byRule = newest("Prepare slides #todo");
    expect(personalBoard()).toEqual(expect.any(String));
    expect([boardOf(byHand), boardOf(byRule)]).toEqual([personalBoard(), personalBoard()]);
    for (const id of [byHand, byRule]) {
      expect((await call("GET", `/api/work-items/${id}`, undefined, await toolHeaders())).status).toBe(404);
    }
  });

  it("does the same for a member's calendar, on the member's own personal board", async () => {
    const { createUser } = await import("../../../accounts/users.js");
    const { updateOwnerSettings } = await import("../../store.js");
    const { saveConnectionSettings } = await import("../connections.js");
    const member = createUser(h.db, { email: "member@example.test", displayName: "Member", passwordHash: null, createdBy: "@operator" }).id;
    const owner = `user:${member}`;
    // Members have no routes to Google yet: connected as those routes would, through the same OAuth and sync.
    const { auth, sync, config } = h.services();
    updateOwnerSettings(h.db, owner, { enabled: true }, config);
    const { state } = auth.start(owner);
    await auth.finish(state, `http://127.0.0.1:7799/api/calendar/google/callback?state=${state}&code=SECRET-code`, owner);
    saveConnectionSettings(h.db, owner, { readCalendars: [{ id: WORK, name: "Work" }], todoRules: { titleTag: "#todo" } });
    h.google.userAdds(WORK, "r1", timed(MONDAY, "13:00", "14:00", "Water the plants #todo"));
    await sync.sync(owner);
    const board = h.db.prepare("SELECT department FROM board_privacy WHERE personal_owner = ?").pluck().get(owner);
    expect(board).toEqual(expect.any(String));
    expect(boardOf(newest("Water the plants #todo"))).toBe(board);
    expect(h.db.prepare("SELECT role FROM board_members WHERE department = ? AND user_id = ?").pluck().get(board, member)).toBe("owner");
  });

  it("leaves a rule's board that was made private without the owner", async () => {
    const { ensureDepartmentRegistered } = await import("../../../work-items/store.js");
    ensureDepartmentRegistered("theirs");
    await choose({ id: WORK });
    await rules({ titleTag: "#todo", board: "theirs" });
    h.db.prepare(
      `INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at, created_by)
       VALUES ('theirs', 1, 'user:someone', 'user:someone', '2027-01-04T08:00:00.000Z', 'user:someone')`,
    ).run();
    h.google.userAdds(WORK, "r1", timed(MONDAY, "13:00", "14:00", "Read the minutes #todo"));
    await h.sync();
    expect(boardOf(newest("Read the minutes #todo"))).toBe(personalBoard());
  });

  it("refuses rules it cannot read", async () => {
    for (const todoRules of [[], { titleTag: 3 }, { calendars: "all" }, { board: "nowhere" }, { extra: true }]) {
      expect((await call("PATCH", "/api/calendar/google", { todoRules })).status).toBe(400);
    }
  });
});
