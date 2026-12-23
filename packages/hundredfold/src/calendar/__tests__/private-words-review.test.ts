import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, busyBy, call, changesAs, everyRowOf, expectStatus, heldBusy, hold, leaks, MONDAY, readAs, REASON, resetCast, send, startCast, TITLE, type Cast,
} from "./private-words-harness.js";
import { mcpClient } from "./mcp-client.js";
import { grantEmployee, makePrivate, markSession } from "./private-boards-fixture.js";
import { planned, settle, stopCalendar } from "./placement-harness.js";

/**
 * What QA found of the first version of plan calls C56 and C57: a client that sent a field back as it read it changed it,
 * and a few private words showed or did what an ordinary one does not. No write makes private words now, so the words these tests
 * read, send back, undo and replace are written by the real routes and then held (`hold`, `heldBusy`).
 */

let cast: Cast;
beforeAll(async () => {
  cast = await startCast();
}, 60_000);
afterAll(stopCalendar);
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  resetCast(cast);
});

const rowOf = (id: string) => cast.db.prepare("SELECT title, reason FROM calendar_busy_blocks WHERE id = ?").get(id);
const liveFields = () => (cast.db.prepare("SELECT field FROM calendar_private_words WHERE side = 'live' ORDER BY field").pluck().all());
const patch = (id: string, who: Record<string, string> | undefined, body: Record<string, unknown>) =>
  expectStatus(call("PATCH", `/api/calendar/busy/${id}`, body, who), 200);
const count = (value: unknown): number => (Array.isArray(value) ? value.length : Number(value));

describe("the reason on a write that moves the plan", () => {
  it("goes on the record as written by re-planning, which releases what has begun", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    await planned("Write the report", { estimateMin: 120 }, { dueAt: at("2027-01-08", "17:00") });
    await settle();
    vi.setSystemTime(new Date(at(MONDAY, "15:00")));
    const done = await expectStatus(send("POST", "/api/calendar/replan-from-now", { owner: "@operator", reason: REASON }, cast.marked), 200);
    // Something was released, so a change was recorded to hold the reason.
    expect(count(done.released)).toBeGreaterThan(0);
    expect(cast.db.prepare("SELECT COUNT(*) FROM calendar_private_words").pluck().get()).toBe(0);
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(true);
    expect(leaks(await changesAs(cast.outsider))).toBe(true);
    expect(leaks(await changesAs())).toBe(true);
  });

  it("goes on the record as written by lightening a day that is over full", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    await planned("high", { estimateMin: 240 }, { department: "platform", priority: 3 });
    await planned("medium", { estimateMin: 120 }, { department: "platform", priority: 2 });
    await planned("low", { estimateMin: 120 }, { department: "platform", priority: 1 });
    await settle();
    const done = await expectStatus(send("POST", `/api/calendar/day-load/${MONDAY}/defer`, { owner: "@operator", reason: REASON }, cast.marked), 200);
    expect(count(done.moved)).toBeGreaterThan(0);
    expect(cast.db.prepare("SELECT COUNT(*) FROM calendar_private_words").pluck().get()).toBe(0);
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(true);
    expect(leaks(await changesAs(cast.outsider))).toBe(true);
  });
});

describe("a client that sends a field back as it read it", () => {
  it("changes nothing when it is a reader of the words: they stay private and the time moves", async () => {
    const { id } = await heldBusy(cast);
    const shown = (await readAs()).busy.find((busy: { id: string }) => busy.id === id);
    expect(shown.title).toBe(TITLE);
    await patch(id, undefined, { title: shown.title, note: REASON, start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") });
    expect(rowOf(id)).toEqual({ title: null, reason: null });
    expect(liveFields()).toEqual(["note", "title"]);
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    const hidden = await readAs(cast.outsider);
    expect(hidden.busy).toContainEqual(expect.objectContaining({ id, title: null, start: at(MONDAY, "13:00") }));
    expect(leaks(hidden)).toBe(false);
    expect(leaks(await changesAs(cast.outsider))).toBe(false);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
  });

  it("changes nothing when it leaves the title out, as the editor does for one it was not shown", async () => {
    const { id } = await heldBusy(cast);
    await patch(id, cast.outsider, { start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00"), allDay: false, repeat: null });
    expect(liveFields()).toEqual(["note", "title"]);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
  });

  it("still replaces the words when what it sends is not what it was shown", async () => {
    const { id } = await heldBusy(cast);
    await patch(id, undefined, { title: "Dentist" });
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: null });
    expect(liveFields()).toEqual(["note"]);
  });
});

describe("undoing", () => {
  it("a removed day looks the same to a reader off the board with private words as without", async () => {
    const run = async (reason?: string) => {
      resetCast(cast);
      await expectStatus(send("PUT", "/api/calendar/overrides/2027-01-08", { owner: "@operator", kind: "off", ...(reason ? { reason } : {}) }, cast.marked), 200);
      hold(cast);
      await expectStatus(send("DELETE", "/api/calendar/overrides/2027-01-08?owner=@operator", {}, cast.outsider), 200);
      const last = (await changesAs(cast.outsider))[0]!;
      await expectStatus(call("POST", `/api/calendar/changes/${last.id}/undo`, {}, cast.outsider), 200);
      return (await readAs(cast.outsider)).overrides;
    };
    const withWords = await run(REASON);
    const without = await run();
    expect(leaks(withWords)).toBe(false);
    expect(withWords).toEqual(without);
    expect(withWords).toContainEqual(expect.objectContaining({ date: "2027-01-08", reason: "Undone" }));
    // The private reason came back with the day, for those who may read it.
    resetCast(cast);
    await run(REASON);
    expect((await readAs()).overrides).toContainEqual(expect.objectContaining({ date: "2027-01-08", reason: REASON }));
  });

  it("an earlier change is superseded once a private note was put on the block since, and is undoable again when that is undone", async () => {
    const { id } = await busyBy(cast.outsider, { title: "Dentist", note: undefined, reason: undefined });
    await patch(id, cast.outsider, { start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") });
    await patch(id, cast.marked, { note: REASON });
    hold(cast);
    const movedOf = async () => (await changesAs(cast.outsider)).find((change) => change.entityId === id && change.before?.start === at(MONDAY, "10:00"))!;
    // The note is part of what an undo compares (plan call C69), so the move is not put back over it.
    expect((await movedOf()).undoable).toBe(false);
    const noted = (await changesAs(cast.outsider)).find((change) => change.entityId === id && change.after?.note === null && change.before?.start === at(MONDAY, "13:00"))!;
    await expectStatus(call("POST", `/api/calendar/changes/${noted.id}/undo`, {}, cast.outsider), 200);
    expect(cast.db.prepare("SELECT field, words FROM calendar_private_words WHERE side = 'live'").all()).toEqual([]);
    expect((await movedOf()).undoable).toBe(true);
    await expectStatus(call("POST", `/api/calendar/changes/${(await movedOf()).id}/undo`, {}, cast.outsider), 200);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, start: at(MONDAY, "10:00") }));
  });

  it("is still refused when the private title it would put over has changed", async () => {
    const { id } = await heldBusy(cast);
    await patch(id, cast.marked, { start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") });
    await patch(id, cast.marked, { title: `${TITLE} two` });
    const moved = (await changesAs()).find((change) => change.entityId === id && change.before?.start === at(MONDAY, "10:00"))!;
    expect(moved.undoable).toBe(false);
  });
});

describe("clearing and replacing a busy block's reason", () => {
  it("a null reason clears a private one, and a marked session's reason is the row's own", async () => {
    const { id } = await busyBy(cast.outsider, { title: "Dentist", note: "ordinary" });
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: "ordinary" });
    await patch(id, cast.marked, { note: REASON });
    // A marked session's note goes on the row as written; the words below were kept apart before that stopped.
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: REASON });
    expect(liveFields()).toEqual([]);
    hold(cast);
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: null });
    expect(liveFields()).toEqual(["note"]);
    expect(leaks(everyRowOf(cast.db, "calendar_busy_blocks"))).toBe(false);
    await patch(id, undefined, { note: null });
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: null });
    expect(liveFields()).toEqual([]);
    expect(leaks(await readAs())).toBe(false);
  });

  it("an empty reason or title from someone who may not read the words leaves them, as it cannot clear what it cannot see", async () => {
    const { id } = await heldBusy(cast);
    await patch(id, cast.outsider, { note: null, title: null });
    expect(liveFields()).toEqual(["note", "title"]);
    await patch(id, cast.outsider, { note: null, title: null });
    expect(liveFields()).toEqual(["note", "title"]);
    // The reply shows nothing either way, and one who may read them clears them.
    await patch(id, undefined, { note: null, title: null });
    expect(liveFields()).toEqual([]);
  });
});

/** The whole entry sent back with only its time changed: by one who reads the words, and by one who is shown "Busy". */
describe("the whole entry sent back with only the time changed", () => {
  const later = { start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") };

  it("busy time, by a client of the web editor or an agent's update", async () => {
    const { id } = await heldBusy(cast);
    const shown = (who?: Record<string, string>) => readAs(who).then((read) => read.busy.find((busy: { id: string }) => busy.id === id));
    const reader = await shown();
    await patch(id, undefined, { title: reader.title, note: REASON, ...later, allDay: false, repeat: null, bufferBeforeMin: null, bufferAfterMin: null });
    const other = await shown(cast.outsider);
    expect(other.title).toBeNull();
    await patch(id, cast.outsider, { title: other.title, note: null, start: at(MONDAY, "15:00"), end: at(MONDAY, "16:00") });
    expect(liveFields()).toEqual(["note", "title"]);
    expect(rowOf(id)).toEqual({ title: null, reason: null });
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    expect((await shown()).title).toBe(TITLE);
    expect((await shown(cast.outsider)).start).toBe(at(MONDAY, "15:00"));
  });

  it("time off", async () => {
    await expectStatus(send("POST", "/api/calendar/time-off", { owner: "@operator", from: "2027-01-06", to: "2027-01-07", note: REASON }, cast.marked), 201);
    hold(cast);
    const id = cast.db.prepare("SELECT id FROM calendar_busy_blocks").pluck().get() as string;
    const whole = (read: { title: string | null }) => ({ title: read.title, note: null, start: "2027-01-07", end: "2027-01-08", allDay: true });
    const one = (who?: Record<string, string>) => readAs(who, "2027-01-04").then((read) => read.busy.find((busy: { id: string }) => busy.id === id));
    await patch(id, undefined, { ...whole(await one()), note: REASON });
    await patch(id, cast.outsider, whole(await one(cast.outsider)));
    expect(liveFields()).toEqual(["note"]);
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    expect(leaks(await readAs(cast.outsider, "2027-01-04"))).toBe(false);
  });

  it("a day's change", async () => {
    const put = (who: Record<string, string> | undefined, body: Record<string, unknown>) =>
      expectStatus(send("PUT", "/api/calendar/overrides/2027-01-08", { owner: "@operator", ...body }, who), 200);
    await put(cast.marked, { kind: "stop_early", ranges: [["00:00", "15:00"]], reason: REASON });
    hold(cast);
    const read = (who?: Record<string, string>) => readAs(who).then((all) => all.overrides.find((day: { date: string }) => day.date === "2027-01-08"));
    // A reader sends it back, with the new hours and the reason as shown.
    await put(undefined, { kind: "stop_early", ranges: [["00:00", "14:00"]], reason: (await read()).reason });
    expect(await read()).toMatchObject({ ranges: [["00:00", "14:00"]], reason: REASON });
    // One who is shown no reason sends it back as shown: none, or left out.
    await put(cast.outsider, { kind: "stop_early", ranges: [["00:00", "13:00"]], reason: (await read(cast.outsider)).reason ?? null });
    await put(cast.outsider, { kind: "stop_early", ranges: [["00:00", "12:00"]] });
    expect(await read(cast.outsider)).toMatchObject({ ranges: [["00:00", "12:00"]], reason: null });
    expect(await read()).toMatchObject({ ranges: [["00:00", "12:00"]], reason: REASON });
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    // A reader who leaves the reason out replaces the day with none, as for an ordinary reason.
    await put(undefined, { kind: "off", ranges: [] });
    expect((await read()).reason).toBeNull();
  });

  it("the calendar tool's update", async () => {
    const { id } = await heldBusy(cast);
    const update = async (who: string, args: Record<string, unknown>) => (await mcpClient(who)).calendar({ op: "busy", owner: "@operator", args: { id, ...args } });
    const inside = await mcpClient(cast.unmarkedId);
    // The employee on the board reads it, then sends it back with a new time.
    expect(await inside.calendar({ op: "read", owner: "@operator", from: MONDAY, to: "2027-01-10" })).toContain(TITLE);
    expect(await update(cast.unmarkedId, { title: TITLE, ...later })).toMatch(/Changed Unavailable/);
    expect(liveFields()).toEqual(["note", "title"]);
    expect(rowOf(id)).toEqual({ title: null, reason: null });
    // One off the board is shown "Busy" and sends no title, or a null one.
    expect(await update(cast.outsiderId, { title: null, start: at(MONDAY, "15:00"), end: at(MONDAY, "16:00") })).toMatch(/^Changed Unavailable \S+: Busy,/);
    expect(await update(cast.outsiderId, { start: at(MONDAY, "17:00"), end: at(MONDAY, "18:00") })).toMatch(/^Changed Unavailable/);
    expect(liveFields()).toEqual(["note", "title"]);
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, title: TITLE, start: at(MONDAY, "17:00") }));
  });
});

describe("words from more than one board", () => {
  it("are shown only to a reader of every one of them", async () => {
    makePrivate(cast.db, "attic");
    grantEmployee(cast.db, "attic", "resident");
    markSession(cast.db, cast.markedId, "attic");
    const { id } = await heldBusy(cast, {}, ["attic", "home"]);
    expect(cast.db.prepare("SELECT DISTINCT boards FROM calendar_private_words WHERE side = 'live'").pluck().all()).toEqual(['["attic","home"]']);
    const titleAs = async (who?: Record<string, string>) =>
      (await readAs(who)).busy.find((busy: { id: string }) => busy.id === id).title;
    // On `home` only: reads one of the two boards, so is shown "Busy" and nothing says more.
    const one = await readAs(cast.unmarked);
    expect(leaks(one)).toBe(false);
    expect(await titleAs(cast.unmarked)).toBeNull();
    expect(leaks(await changesAs(cast.unmarked))).toBe(false);
    // The operator, and a session of the employee on both boards, read both.
    expect(await titleAs()).toBe(TITLE);
    expect(await titleAs(cast.marked)).toBe(TITLE);
    expect(leaks(await changesAs())).toBe(true);
  });
});
