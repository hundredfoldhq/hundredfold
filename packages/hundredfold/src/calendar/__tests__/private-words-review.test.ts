import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, busyBy, call, changesAs, everyRowOf, expectStatus, leaks, MONDAY, readAs, REASON, resetCast, send, startCast, TITLE, type Cast,
} from "./private-words-harness.js";
import { planned, settle, stopCalendar } from "./placement-harness.js";

/**
 * What QA found of the first version of plan calls C56 and C57: the reason on re-plan and on lighten a day was kept in
 * plain text, a client that sent a field back as it read it changed it, and a few private words showed or did what an
 * ordinary one does not.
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
  it("is kept as private words by re-planning, which releases what has begun", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    await planned("Write the report", { estimateMin: 120 }, { dueAt: at("2027-01-08", "17:00") });
    await settle();
    vi.setSystemTime(new Date(at(MONDAY, "15:00")));
    const done = await expectStatus(send("POST", "/api/calendar/replan-from-now", { owner: "@operator", reason: REASON }, cast.marked), 200);
    // Something was released, so a change was recorded to hold the reason.
    expect(count(done.released)).toBeGreaterThan(0);
    expect(cast.db.prepare("SELECT COUNT(*) FROM calendar_private_words WHERE side = 'reason'").pluck().get()).toBeGreaterThan(0);
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    expect(leaks(await changesAs(cast.outsider))).toBe(false);
    expect(leaks(await readAs(cast.outsider))).toBe(false);
    expect(leaks(await changesAs())).toBe(true);
  });

  it("is kept as private words by lightening a day that is over full", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    await planned("high", { estimateMin: 240 }, { department: "platform", priority: 3 });
    await planned("medium", { estimateMin: 120 }, { department: "platform", priority: 2 });
    await planned("low", { estimateMin: 120 }, { department: "platform", priority: 1 });
    await settle();
    const done = await expectStatus(send("POST", `/api/calendar/day-load/${MONDAY}/defer`, { owner: "@operator", reason: REASON }, cast.marked), 200);
    expect(count(done.moved)).toBeGreaterThan(0);
    expect(cast.db.prepare("SELECT COUNT(*) FROM calendar_private_words WHERE side = 'reason'").pluck().get()).toBeGreaterThan(0);
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    expect(leaks(await changesAs(cast.outsider))).toBe(false);
    expect(leaks(await readAs(cast.outsider))).toBe(false);
  });
});

describe("a client that sends a field back as it read it", () => {
  it("changes nothing when it is a reader of the words: they stay private and the time moves", async () => {
    const { id } = await busyBy(cast.marked);
    const shown = (await readAs()).busy.find((busy: { id: string }) => busy.id === id);
    expect(shown.title).toBe(TITLE);
    await patch(id, undefined, { title: shown.title, reason: REASON, start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") });
    expect(rowOf(id)).toEqual({ title: null, reason: null });
    expect(liveFields()).toEqual(["reason", "title"]);
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    const hidden = await readAs(cast.outsider);
    expect(hidden.busy).toContainEqual(expect.objectContaining({ id, title: null, start: at(MONDAY, "13:00") }));
    expect(leaks(hidden)).toBe(false);
    expect(leaks(await changesAs(cast.outsider))).toBe(false);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
  });

  it("changes nothing when it leaves the title out, as the editor does for one it was not shown", async () => {
    const { id } = await busyBy(cast.marked);
    await patch(id, cast.outsider, { start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00"), allDay: false, repeat: null });
    expect(liveFields()).toEqual(["reason", "title"]);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
  });

  it("still replaces the words when what it sends is not what it was shown", async () => {
    const { id } = await busyBy(cast.marked);
    await patch(id, undefined, { title: "Dentist" });
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: null });
    expect(liveFields()).toEqual(["reason"]);
  });
});

describe("undoing", () => {
  it("a removed day looks the same to a reader off the board with private words as without", async () => {
    const run = async (reason?: string) => {
      resetCast(cast);
      await expectStatus(send("PUT", "/api/calendar/overrides/2027-01-08", { owner: "@operator", kind: "off", ...(reason ? { reason } : {}) }, cast.marked), 200);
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

  it("an earlier change stays undoable when only a private reason was added since, and keeps that reason", async () => {
    const { id } = await busyBy(cast.outsider, { title: "Dentist", reason: undefined });
    await patch(id, cast.outsider, { start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") });
    await patch(id, cast.marked, { reason: REASON });
    const moved = (await changesAs(cast.outsider)).find((change) => change.entityId === id && change.before?.start === at(MONDAY, "10:00"))!;
    expect(moved.undoable).toBe(true);
    await expectStatus(call("POST", `/api/calendar/changes/${moved.id}/undo`, {}, cast.outsider), 200);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, start: at(MONDAY, "10:00") }));
    expect(cast.db.prepare("SELECT field, words FROM calendar_private_words WHERE side = 'live'").all()).toEqual([{ field: "reason", words: REASON }]);
  });

  it("is still refused when the private title it would put over has changed", async () => {
    const { id } = await busyBy(cast.marked);
    await patch(id, cast.marked, { start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") });
    await patch(id, cast.marked, { title: `${TITLE} two` });
    const moved = (await changesAs()).find((change) => change.entityId === id && change.before?.start === at(MONDAY, "10:00"))!;
    expect(moved.undoable).toBe(false);
  });
});

describe("clearing and replacing a busy block's reason", () => {
  it("a null reason clears a private one, and a private reason leaves the row null", async () => {
    const { id } = await busyBy(cast.outsider, { title: "Dentist", reason: "ordinary" });
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: "ordinary" });
    await patch(id, cast.marked, { reason: REASON });
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: null });
    expect(liveFields()).toEqual(["reason"]);
    expect(leaks(everyRowOf(cast.db, "calendar_busy_blocks"))).toBe(false);
    await patch(id, undefined, { reason: null });
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: null });
    expect(liveFields()).toEqual([]);
    expect(leaks(await readAs())).toBe(false);
  });

  it("a null reason from a session that may not read it clears it as well", async () => {
    const { id } = await busyBy(cast.marked);
    await patch(id, cast.outsider, { reason: null });
    expect(liveFields()).toEqual(["title"]);
  });
});
