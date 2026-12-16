import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, emptyRuns, resetSettings, sized, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, schedule, settle, spans } from "./placement-harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";
import { NOT_SCHEDULED_WORDS, OWN_REASONS, type NotScheduledWhy } from "../not-scheduled.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * The Planned line of a Todo (plan call C62), and what takes a Todo off the calendar (C63): whether and when it is
 * scheduled, who may be told, and Auto-schedule turned off or Remove from calendar as one change one Undo puts back.
 */

const TUESDAY = "2027-01-05";
let h: RunsHarness;

beforeAll(async () => {
  h = await startRuns({ nextTick: () => null });
}, 60_000);
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  resetSettings();
  h.db.exec("DELETE FROM work_item_sprints; DELETE FROM sprints");
});

const readPlanned = async (todoId: string, who: Record<string, string> = {}) =>
  (await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`, undefined, who), 200)).planned;
const busy = async (start: string, end: string): Promise<string> =>
  (await expectStatus(call("POST", "/api/calendar/busy", { start, end }), 201)).busy.id;
const pin = (blockId: string) => expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, { pinned: true }, sized), 200);
const lastChange = (where: string, ...args: unknown[]): string =>
  h.db.prepare(`SELECT id FROM calendar_changes WHERE ${where} ORDER BY rowid DESC LIMIT 1`).pluck().get(...args) as string;
const undo = (change: string) => call("POST", `/api/calendar/changes/${change}/undo`, {}, {});
const remaining = (todoId: string): number => h.db.prepare("SELECT COUNT(*) FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(todoId) as number;
const version = async (todoId: string): Promise<number> => (await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200)).version;
const patch = async (todoId: string, body: Record<string, unknown>, status = 200) =>
  expectStatus(call("PATCH", `/api/work-items/${todoId}/schedule`, { expectedVersion: await version(todoId), ...body }), status);
/** Auto-schedule off as an earlier version left it: the Todo keeps its unpinned blocks. */
const leftOff = (todoId: string): void => void h.db.prepare("UPDATE todo_schedule SET auto_schedule = 0 WHERE todo_id = ?").run(todoId);
/** A Todo with three blocks, split by two meetings, the first of which starts at 09:00. */
async function threeBlocks(): Promise<string> {
  await busy(at(MONDAY, "10:00"), at(MONDAY, "10:30"));
  await busy(at(MONDAY, "11:30"), at(MONDAY, "12:00"));
  return planned("Report", { estimateMin: 180, minChunkMin: 30 });
}

describe("the Planned line", () => {
  it("says Auto-schedule is off for a Todo that was never scheduled", async () => {
    const todoId = await createTodo({ title: "Plain" });
    expect(await readPlanned(todoId)).toEqual({ state: "not_scheduled", why: "auto_off", text: "Auto-schedule is off" });
  });

  it("gives a Todo's blocks, in the calendar's zone, and the ones after the next", async () => {
    const todoId = await threeBlocks();
    const line = await readPlanned(todoId);
    expect(line).toMatchObject({ state: "planned", timeZone: "Europe/London", atFixedTime: false, removable: 3 });
    expect(line.blocks).toHaveLength(3);
    // The calendar keeps ten minutes free after a meeting.
    expect(spans(line.blocks)).toEqual(["04 09:00-10:00", "04 10:40-11:30", "04 12:10-13:20"]);
    expect(line.blocks[0]).toMatchObject({ pinned: false, fixed: false, doneMin: 0 });
    expect(line.rest).toBeUndefined();
  });

  it("leaves out a block that is over, and counts only those that have not started as removable", async () => {
    const todoId = await threeBlocks();
    const [, second, third] = await blocksOf(todoId);
    vi.setSystemTime(new Date(at(MONDAY, "10:45")));
    const line = await readPlanned(todoId);
    // The first is over, the second is under way and stays a record, and only the third has not started.
    expect(line.blocks.map((block: { id: string }) => block.id)).toEqual([second!.id, third!.id]);
    expect(line.removable).toBe(1);
  });

  it("says what is still to place when the calendar has time for only some of it", async () => {
    const todoId = await planned("Huge", { estimateMin: 7000 });
    const line = await readPlanned(todoId);
    expect(line.state).toBe("planned");
    expect(line.rest).toMatchObject({ why: "no_free_time", text: NOT_SCHEDULED_WORDS.no_free_time });
    expect(line.rest.min).toBeGreaterThan(0);
  });

  it("says it is at its fixed time, which is where to change it", async () => {
    const todoId = await createTodo({ title: "Meeting" });
    await schedule(todoId, { fixedStart: at(TUESDAY, "09:00"), fixedDurationMin: 30 });
    const line = await readPlanned(todoId);
    expect(line).toMatchObject({ state: "planned", atFixedTime: true, removable: 1 });
    expect(spans(line.blocks)).toEqual(["05 09:00-09:30"]);
    expect(line.blocks[0].fixed).toBe(true);
  });

  it("has no line for a fixed time that is over, or a Todo that is closed", async () => {
    const todoId = await createTodo({ title: "Meeting" });
    await schedule(todoId, { fixedStart: at(MONDAY, "09:00"), fixedDurationMin: 30 });
    vi.setSystemTime(new Date(at(MONDAY, "12:00")));
    expect(await readPlanned(todoId)).toBeNull();
    const closed = await planned("Report", { estimateMin: 60 });
    h.db.prepare("UPDATE work_items SET status = 'cancelled' WHERE id = ?").run(closed);
    expect(await readPlanned(closed)).toBeNull();
  });

  it("says Auto-schedule is off for a Todo that holds only a pinned block, and still gives the block", async () => {
    const todoId = await planned("Report", { estimateMin: 60 });
    const [block] = await blocksOf(todoId);
    await pin(block!.id);
    await patch(todoId, { autoSchedule: false });
    const line = await readPlanned(todoId);
    expect(line).toMatchObject({ state: "planned", removable: 1 });
    expect(spans(line.blocks)).toEqual(spans([block!]));
  });

  it("says its sprint hasn't started", async () => {
    const { createSprint } = await import("../../work-items/sprints.js");
    createSprint({ name: "Next" });
    const todoId = await planned("Report", { estimateMin: 60 });
    (await import("../../work-items/sprint-membership.js")).setWorkItemSprint(todoId, "Next", "test");
    await settle();
    expect(await readPlanned(todoId)).toEqual({ state: "not_scheduled", why: "sprint_not_started", text: NOT_SCHEDULED_WORDS.sprint_not_started });
  });

  it("says no single slot is long enough, and no free time", async () => {
    const one = await planned("Long", { estimateMin: 900, noChunks: true });
    expect(await readPlanned(one)).toMatchObject({ state: "not_scheduled", why: "no_single_slot", text: NOT_SCHEDULED_WORDS.no_single_slot });
    emptyCalendar(h.db);
    await busy(at(MONDAY, "00:00"), "2027-02-20T00:00:00.000Z");
    const none = await planned("Squeezed", { estimateMin: 60 });
    expect(await readPlanned(none)).toMatchObject({ state: "not_scheduled", why: "no_free_time" });
  });

  it("says it needs an estimate", async () => {
    const todoId = await planned("Report", { estimateMin: 60 });
    // The calendar is turned off, so nothing gives the Todo its default estimate and plans it.
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    h.db.prepare("UPDATE todo_schedule SET estimate_min = NULL, estimate_kind = NULL WHERE todo_id = ?").run(todoId);
    h.db.prepare("DELETE FROM calendar_work_blocks WHERE todo_id = ?").run(todoId);
    expect(await readPlanned(todoId)).toEqual({ state: "not_scheduled", why: "needs_estimate", text: NOT_SCHEDULED_WORDS.needs_estimate });
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
  });

  it("says the calendar is off", async () => {
    const todoId = await planned("Report", { estimateMin: 60 });
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    h.db.prepare("DELETE FROM calendar_work_blocks WHERE todo_id = ?").run(todoId);
    expect(await readPlanned(todoId)).toEqual({ state: "not_scheduled", why: "calendar_off", text: NOT_SCHEDULED_WORDS.calendar_off });
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
  });

  it("says it is being planned in the moment between turning Auto-schedule on and the plan", async () => {
    const todoId = await createTodo({ title: "Report" });
    const reply = await patch(todoId, { autoSchedule: true, estimateMin: 60 });
    expect(reply.planned).toEqual({ state: "not_scheduled", why: "waiting", text: NOT_SCHEDULED_WORDS.waiting });
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-10:00"]);
    expect((await readPlanned(todoId)).state).toBe("planned");
  });

  it("has a word for every reason the placer can give", () => {
    const reasons: NotScheduledWhy[] = ["no_free_time", "beyond_horizon", "no_schedule", "no_single_slot", "sprint_not_started"];
    for (const why of reasons) expect(NOT_SCHEDULED_WORDS[why].length).toBeGreaterThan(5);
  });
});

describe("the Planned line, read by someone who may not read the calendar", () => {
  const stranger = async () => asSession(h.registry.createSession({ engine: "codex", source: "web", sourceRef: "web:stranger" } as never).id);

  it("is given the reasons that are about the Todo", async () => {
    const who = await stranger();
    const off = await createTodo({ title: "Plain" });
    expect(await readPlanned(off, who)).toMatchObject({ state: "not_scheduled", why: "auto_off" });
    const sprint = await planned("Report", { estimateMin: 60 });
    const { createSprint } = await import("../../work-items/sprints.js");
    createSprint({ name: "Later" });
    (await import("../../work-items/sprint-membership.js")).setWorkItemSprint(sprint, "Later", "test");
    expect(await readPlanned(sprint, who)).toMatchObject({ state: "not_scheduled", why: "sprint_not_started" });
    expect([...OWN_REASONS].sort()).toEqual(["auto_off", "needs_estimate", "sprint_not_started"]);
  });

  it("is told nothing of the owner's time: no block, and no 'no free time' for work with no room", async () => {
    const who = await stranger();
    const placed = await planned("Report", { estimateMin: 60 });
    expect((await blocksOf(placed))).toHaveLength(1);
    expect(await readPlanned(placed, who)).toBeNull();
    await busy(at(MONDAY, "00:00"), "2027-02-20T00:00:00.000Z");
    const squeezed = await planned("Squeezed", { estimateMin: 60 });
    expect(await readPlanned(squeezed)).toMatchObject({ why: "no_free_time" });
    expect(await readPlanned(squeezed, who)).toBeNull();
    const fixed = await createTodo({ title: "Fixed" });
    await schedule(fixed, { fixedStart: at(TUESDAY, "09:00"), fixedDurationMin: 30 });
    expect(await readPlanned(fixed, who)).toBeNull();
  });

  it("is no more than the reply of the owner's own reads says of it", async () => {
    const who = await stranger();
    const todoId = await planned("Report", { estimateMin: 60 });
    const reply = await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`, undefined, who), 200);
    expect(JSON.stringify(reply)).not.toContain(at(MONDAY, "09:00"));
    expect(reply.planned).toBeNull();
  });
});

describe("turning Auto-schedule off", () => {
  it("takes the blocks that have not started, and leaves pinned ones and those under way, in one change", async () => {
    const todoId = await threeBlocks();
    const [first, second, third] = await blocksOf(todoId);
    await pin(second!.id);
    vi.setSystemTime(new Date(at(MONDAY, "09:30")));
    const reply = await patch(todoId, { autoSchedule: false, reason: "not now" });
    expect(reply.autoSchedule).toBe(false);
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ id: first!.id }), expect.objectContaining({ id: second!.id })]);
    expect(third).toBeDefined();
    const set = h.db.prepare("SELECT entity, reason FROM calendar_changes WHERE at = (SELECT at FROM calendar_changes ORDER BY rowid DESC LIMIT 1) ORDER BY rowid").all();
    expect(set).toEqual([{ entity: "todo_schedule", reason: "not now" }, { entity: "block", reason: "not now" }]);
  });

  it("names the change in the reply, which is the one to Undo", async () => {
    const todoId = await threeBlocks();
    const reply = await patch(todoId, { autoSchedule: false });
    expect(reply.changeId).toBe(lastChange("entity = 'todo_schedule' AND entity_id = ?", todoId));
    expect((await undo(reply.changeId)).status).toBe(200);
    expect(remaining(todoId)).toBe(3);
    const plain = await patch(todoId, { estimateMin: 200 });
    expect(plain.changeId).toBeUndefined();
  });

  it("is not placed again by the repair that follows", async () => {
    const todoId = await threeBlocks();
    await patch(todoId, { autoSchedule: false });
    expect(remaining(todoId)).toBe(0);
    h.repair.run("@operator");
    await settle();
    expect(remaining(todoId)).toBe(0);
  });

  it("is put back by one Undo, blocks and Auto-schedule together", async () => {
    const todoId = await threeBlocks();
    const before = spans(await blocksOf(todoId));
    await patch(todoId, { autoSchedule: false });
    expect(remaining(todoId)).toBe(0);
    const reply = await undo(lastChange("entity = 'todo_schedule' AND entity_id = ?", todoId));
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect((await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200)).autoSchedule).toBe(true);
    expect(spans(await blocksOf(todoId))).toEqual(before);
    h.repair.run("@operator");
    expect(spans(await blocksOf(todoId))).toEqual(before);
  });

  it("is put back each time it is turned off and undone again, even in the same moment", async () => {
    const todoId = await threeBlocks();
    const before = spans(await blocksOf(todoId));
    for (let round = 0; round < 2; round++) {
      await patch(todoId, { autoSchedule: false });
      expect(remaining(todoId)).toBe(0);
      const reply = await undo(lastChange("entity = 'todo_schedule' AND entity_id = ?", todoId));
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expect(spans(await blocksOf(todoId))).toEqual(before);
    }
  });

  it("writes no block change when it takes none", async () => {
    const todoId = await createTodo({ title: "Plain" });
    await patch(todoId, { estimateMin: 30 });
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_changes WHERE entity = 'block'").pluck().get()).toBe(0);
  });
});

describe("Remove from calendar", () => {
  it("takes every block that has not started, pinned ones too, and turns Auto-schedule off, as one change", async () => {
    const todoId = await threeBlocks();
    const [first, second] = await blocksOf(todoId);
    await pin(second!.id);
    vi.setSystemTime(new Date(at(MONDAY, "09:30")));
    const reply = await patch(todoId, { removeFromCalendar: true });
    expect(reply.autoSchedule).toBe(false);
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ id: first!.id })]);
    expect(reply.planned).toMatchObject({ state: "planned", removable: 0 });
    h.repair.run("@operator");
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ id: first!.id })]);
  });

  it("is one Undo, which puts back the pinned block pinned", async () => {
    const todoId = await threeBlocks();
    const [, second] = await blocksOf(todoId);
    await pin(second!.id);
    const before = spans(await blocksOf(todoId));
    await patch(todoId, { removeFromCalendar: true });
    expect(remaining(todoId)).toBe(0);
    expect((await undo(lastChange("entity = 'todo_schedule' AND entity_id = ?", todoId))).status).toBe(200);
    const back = await blocksOf(todoId);
    expect(spans(back)).toEqual(before);
    expect(back.filter((block) => block.pinned)).toHaveLength(1);
    expect((await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200)).autoSchedule).toBe(true);
  });

  it("is one Undo too for a Todo that was not auto-scheduled and held pinned blocks", async () => {
    const todoId = await threeBlocks();
    for (const block of await blocksOf(todoId)) await pin(block.id);
    await patch(todoId, { autoSchedule: false });
    expect(remaining(todoId)).toBe(3);
    await patch(todoId, { removeFromCalendar: true });
    expect(remaining(todoId)).toBe(0);
    expect((await undo(lastChange("entity = 'todo_schedule' AND entity_id = ?", todoId))).status).toBe(200);
    expect(remaining(todoId)).toBe(3);
  });

  it("leaves out, when put back, a block whose time has been taken since, and puts the rest back", async () => {
    const todoId = await threeBlocks();
    const [first, ...rest] = await blocksOf(todoId);
    const kept = spans(rest);
    await patch(todoId, { autoSchedule: false });
    await busy(first!.start, first!.end);
    const reply = await undo(lastChange("entity = 'todo_schedule' AND entity_id = ?", todoId));
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    // The calendar plans what is left of the work again, in time that is free.
    const back = await blocksOf(todoId);
    expect(spans(back)).toEqual(expect.arrayContaining(kept));
    expect(back.map((block) => block.id)).not.toContain(first!.id);
    expect(back.some((block) => block.start < first!.end && block.end > first!.start)).toBe(false);
    expect((await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200)).autoSchedule).toBe(true);
  });

  it("is refused when put back, whole, if the time of a pinned block has been taken since", async () => {
    const todoId = await threeBlocks();
    const [first] = await blocksOf(todoId);
    await pin(first!.id);
    await patch(todoId, { removeFromCalendar: true });
    await busy(first!.start, first!.end);
    const reply = await undo(lastChange("entity = 'todo_schedule' AND entity_id = ?", todoId));
    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({ code: "calendar_block_no_room" });
    expect(remaining(todoId)).toBe(0);
    expect((await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200)).autoSchedule).toBe(false);
  });

  it("leaves out, when put back, a pinned block that is over by then, and puts the rest back", async () => {
    const todoId = await threeBlocks();
    const [first, ...rest] = await blocksOf(todoId);
    for (const block of [first!, ...rest]) await pin(block.id);
    await patch(todoId, { removeFromCalendar: true });
    vi.setSystemTime(new Date(first!.end));
    expect((await undo(lastChange("entity = 'todo_schedule' AND entity_id = ?", todoId))).status).toBe(200);
    // The first is not put back in a time that has gone; the others are, and the calendar plans what is still to do.
    const back = await blocksOf(todoId);
    expect(back.map((block) => block.id)).not.toContain(first!.id);
    expect(back.filter((block) => block.pinned).map((block) => block.start)).toEqual(rest.map((block) => block.start));
  });

  it("is refused for a Todo with a fixed time, which says where to change it", async () => {
    const todoId = await createTodo({ title: "Meeting" });
    await schedule(todoId, { fixedStart: at(TUESDAY, "09:00"), fixedDurationMin: 30 });
    const reply = await patch(todoId, { removeFromCalendar: true }, 409);
    expect(reply).toMatchObject({ code: "calendar_fixed_time" });
    expect(reply.error).toMatch(/fixed time/);
    expect(remaining(todoId)).toBe(1);
  });

  it("stands alone, and only true is a value", async () => {
    const todoId = await createTodo({ title: "Plain" });
    await patch(todoId, { removeFromCalendar: true, estimateMin: 30 }, 400);
    await patch(todoId, { removeFromCalendar: false }, 400);
  });

  it("is Schedule it that turns Auto-schedule on again, and the blocks come back", async () => {
    const todoId = await planned("Report", { estimateMin: 60 });
    await patch(todoId, { removeFromCalendar: true });
    expect(await readPlanned(todoId)).toMatchObject({ state: "not_scheduled", why: "auto_off" });
    await patch(todoId, { autoSchedule: true });
    h.repair.run("@operator");
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-10:00"]);
  });
});

describe("a clash with a block that is no longer planned again", () => {
  it.each([
    ["a meeting", () => busy(at(MONDAY, "09:00"), at(MONDAY, "09:30"))],
    ["a day off", async () => (await expectStatus(call("PUT", `/api/calendar/overrides/${MONDAY}`, { kind: "off" }, sized), 200))],
  ])("is kept and listed under At risk, when %s lands on it", async (_name, land) => {
    const todoId = await planned("Report", { estimateMin: 60 });
    const [block] = await blocksOf(todoId);
    leftOff(todoId);
    await land();
    h.repair.run("@operator");
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ id: block!.id, start: block!.start })]);
    expect((await readCalendar()).atRisk).toContainEqual(expect.objectContaining({ kind: "conflict", todoId, blockId: block!.id }));
  });

  it("is still let go when the Todo is auto-scheduled, which places it again", async () => {
    const todoId = await planned("Report", { estimateMin: 60 });
    const [block] = await blocksOf(todoId);
    await busy(at(MONDAY, "09:00"), at(MONDAY, "09:30"));
    h.repair.run("@operator");
    expect((await blocksOf(todoId)).map((other) => other.start)).not.toContain(block!.start);
    expect((await readCalendar()).atRisk.filter((item: { kind: string }) => item.kind === "conflict")).toEqual([]);
  });

  it("is no longer listed once the meeting goes", async () => {
    const todoId = await planned("Report", { estimateMin: 60 });
    await blocksOf(todoId);
    leftOff(todoId);
    const meeting = await busy(at(MONDAY, "09:00"), at(MONDAY, "09:30"));
    h.repair.run("@operator");
    expect((await readCalendar()).atRisk.some((item: { kind: string }) => item.kind === "conflict")).toBe(true);
    await expectStatus(call("DELETE", `/api/calendar/busy/${meeting}`, {}, sized), 200);
    expect((await readCalendar()).atRisk.some((item: { kind: string }) => item.kind === "conflict")).toBe(false);
  });
});

describe("the next block of each Todo, for a board's cards", () => {
  const stranger = async () => asSession(h.registry.createSession({ engine: "codex", source: "web", sourceRef: "web:stranger-cards" } as never).id);
  const nextOf = async (ids: string[], who: Record<string, string> = {}) =>
    (await expectStatus(call("GET", `/api/calendar/planned?ids=${ids.join(",")}`, undefined, who), 200)).planned;

  it("is the soonest block that has not ended, in the calendar's zone, and how many follow it", async () => {
    const many = await threeBlocks();
    const single = await planned("One", { estimateMin: 30 });
    await blocksOf(single);
    const reply = await nextOf([many, single, "TSK-404"]);
    expect(reply[many]).toMatchObject({ start: at(MONDAY, "09:00"), end: at(MONDAY, "10:00"), timeZone: "Europe/London", more: 2, fixed: false });
    expect(reply[single]).toMatchObject({ more: 0 });
    expect(Object.keys(reply).sort()).toEqual([many, single].sort());
  });

  it("leaves out a Todo that is closed, has no block, or is on a calendar the reader may not read", async () => {
    const closed = await planned("Done", { estimateMin: 30 });
    await blocksOf(closed);
    h.db.prepare("UPDATE work_items SET status = 'cancelled' WHERE id = ?").run(closed);
    const none = await createTodo({ title: "Plain" });
    const placed = await planned("Placed", { estimateMin: 30 });
    await blocksOf(placed);
    expect(Object.keys(await nextOf([closed, none, placed]))).toEqual([placed]);
    expect(await nextOf([placed], await stranger())).toEqual({});
  });

  it("leaves out a Todo on a private board the reader is not on, though they may read the calendar", async () => {
    makePrivate(h.db, "home");
    const open = await planned("Open", { estimateMin: 30 });
    const hidden = await planned("Hidden", { estimateMin: 30 }, { department: "home" });
    await blocksOf(open);
    await blocksOf(hidden);
    const worker = await asSession(h.registry.createSession({ engine: "codex", source: "web", sourceRef: "web:worker-cards", employee: "route-worker" } as never).id);
    // The same reader is let read the Todo's calendar, so it is the board that keeps one from them.
    expect(Object.keys(await nextOf([open, hidden]))).toEqual(expect.arrayContaining([open, hidden]));
    expect(Object.keys(await nextOf([open, hidden], worker))).toEqual([open]);
  });
});

describe("the Planned line, for a person who has their own calendar alone", () => {
  it("reads the operator's calendar as not theirs, and their own as theirs", async () => {
    const { mayReadCalendar } = await import("../planned.js");
    const member = { kind: "person", slot: "user:usr_member", operator: false, actor: "user:usr_member" } as const;
    expect(mayReadCalendar(h.db, member, "@operator")).toBe(false);
    expect(mayReadCalendar(h.db, { ...member, operator: true, slot: "@operator", actor: "@operator" }, "@operator")).toBe(true);
  });
});
