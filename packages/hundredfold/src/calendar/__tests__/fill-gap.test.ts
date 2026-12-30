import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, resetSettings, sized, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, schedule, settle, spans, type Block } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * The plan follows a change by itself: work done early, and an event, busy time or Todo that goes, leave time the work after it
 * moves up into; and an undo puts the plan back. Read from the database after the repair's own wait, so it is the repair that did it
 * and not the read.
 */

let h: RunsHarness;

beforeAll(async () => {
  h = await startRuns({ nextTick: () => null });
}, 60_000);
afterAll(() => stopRuns(h));
beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  h.db.exec("DELETE FROM calendar_external_events");
  clearPrivacy(h.db);
  emptyRuns(h);
  resetSettings();
  await settle();
  h.repair.settle("@operator");
});

/** Each Todo's blocks as the database has them, once the repair has had its wait. */
async function plan(...ids: string[]): Promise<string[][]> {
  await settle();
  const rows = h.db.prepare(`SELECT "start" AS start, "end" AS "end" FROM calendar_work_blocks WHERE todo_id = ? ORDER BY "start"`);
  return ids.map((id) => spans(rows.all(id) as Block[]));
}

/** Three hour-long Todos from 09:00, and the clock at 09:18: the first is under way. */
async function morning(): Promise<{ ids: [string, string, string]; first: Block; second: Block }> {
  const ids = [await planned("First", { estimateMin: 60 }), await planned("Second", { estimateMin: 60 }), await planned("Third", { estimateMin: 60 })] as [string, string, string];
  expect(await plan(...ids)).toEqual([["04 09:00-10:00"], ["04 10:00-11:00"], ["04 11:00-12:00"]]);
  const [first] = await blocksOf(ids[0]);
  const [second] = await blocksOf(ids[1]);
  vi.setSystemTime(new Date(at(MONDAY, "09:18")));
  return { ids, first: first!, second: second! };
}

const mark = async (block: Pick<Block, "id">, doneMin: number) => expectStatus(call("PATCH", `/api/calendar/blocks/${block.id}`, { doneMin }, sized), 200);
const undo = (id: string) => expectStatus(call("POST", `/api/calendar/changes/${id}/undo`, {}, sized), 200);
const progress = async (id: string) => (await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200)).progressMin;
const close = async (id: string, status: "done" | "backlog", how: { undoClose?: boolean } = {}) =>
  (await import("../../work-items/transitions.js")).transition(id, status, "operator", { human: true, manual: true, ...how });
const MOVED_UP = [["04 09:00-09:20"], ["04 09:20-10:20"], ["04 10:20-11:20"]];
const AS_IT_WAS = [["04 09:00-10:00"], ["04 10:00-11:00"], ["04 11:00-12:00"]];

describe("a block marked done before its end", () => {
  it("ends now with all of its time counted, and the work after it moves up", async () => {
    const { ids, first } = await morning();
    const reply = await mark(first, 60);
    expect(reply.block).toMatchObject({ id: first.id, start: at(MONDAY, "09:00"), end: at(MONDAY, "09:20"), doneMin: 60 });
    expect(await plan(...ids)).toEqual(MOVED_UP);
    expect(await progress(ids[0])).toBe(60);
  });

  it("is taken back whole: its time, its progress and the plan after it", async () => {
    const { ids, first } = await morning();
    const { changeId } = await mark(first, 60);
    await plan();
    await undo(changeId);
    expect(await plan(...ids)).toEqual(AS_IT_WAS);
    expect(await progress(ids[0])).toBe(0);
    expect((await blocksOf(ids[0]))[0]).toMatchObject({ id: first.id, doneMin: 0 });
    // And stays so.
    h.repair.run("@operator");
    expect(await plan(...ids)).toEqual(AS_IT_WAS);
  });

  it("gives back a gap that was there before, too", async () => {
    const { ids, first } = await morning();
    const [third] = await blocksOf(ids[2]);
    // As a run leaves it: at a time of its own, with an hour free before it.
    h.db.prepare(`UPDATE calendar_work_blocks SET "start" = ?, "end" = ?, source = 'run' WHERE id = ?`).run(at(MONDAY, "12:00"), at(MONDAY, "13:00"), third!.id);
    h.repair.settle("@operator");
    const { changeId } = await mark(first, 60);
    expect(await plan(...ids)).toEqual(MOVED_UP);
    await undo(changeId);
    expect(await plan(...ids)).toEqual([["04 09:00-10:00"], ["04 10:00-11:00"], ["04 12:00-13:00"]]);
  });

  it("taken back once the next work has begun, gives back the progress and plans the rest of the work again", async () => {
    const { ids, first } = await morning();
    const { changeId } = await mark(first, 60);
    await plan();
    vi.setSystemTime(new Date(at(MONDAY, "09:40")));
    await undo(changeId);
    expect(await progress(ids[0])).toBe(0);
    const [again, next] = await plan(ids[0], ids[1]);
    expect(next).toEqual(["04 09:20-10:20"]);
    expect(again!.at(-1)).toMatch(/^04 1\d:\d\d-1\d:\d\d$/);
    expect((await blocksOf(ids[0])).filter((block) => block.start >= at(MONDAY, "10:00")).reduce((sum, block) => sum + (Date.parse(block.end) - Date.parse(block.start)) / 60_000, 0)).toBe(60);
  });

  it("before it has begun, goes with its progress kept, and comes back with an undo", async () => {
    const { ids, second } = await morning();
    // More of it is left to do, so the mark does not finish the Todo, whose time would then stay.
    h.db.prepare("UPDATE todo_schedule SET estimate_min = 120 WHERE todo_id = ?").run(ids[1]);
    await expectStatus(call("POST", "/api/calendar/blocks", { todoId: ids[1], start: at("2027-01-06", "15:00"), end: at("2027-01-06", "16:00") }, sized), 201);
    expect(await plan(ids[1])).toEqual([["04 10:00-11:00", "06 15:00-16:00"]]);
    const reply = await mark(second, 60);
    expect(reply).toMatchObject({ removed: true });
    expect(await plan(...ids)).toEqual([["04 09:00-10:00"], ["06 15:00-16:00"], ["04 10:00-11:00"]]);
    expect(await progress(ids[1])).toBe(60);
    await undo(reply.changeId);
    expect(await plan(...ids)).toEqual([AS_IT_WAS[0], [...AS_IT_WAS[1]!, "06 15:00-16:00"], AS_IT_WAS[2]]);
    expect(await progress(ids[1])).toBe(0);
  });

  it("holds its time when only part of it is done", async () => {
    const { ids, first } = await morning();
    await mark(first, 30);
    expect(await plan(...ids)).toEqual(AS_IT_WAS);
  });

  it("leaves a pinned block, and moves what comes after it", async () => {
    const { ids, first, second } = await morning();
    await expectStatus(call("PATCH", `/api/calendar/blocks/${second.id}`, { pinned: true }, sized), 200);
    await schedule(ids[2], { estimateMin: 30 });
    await mark(first, 60);
    expect(await plan(...ids)).toEqual([["04 09:00-09:20"], ["04 10:00-11:00"], ["04 09:20-09:50"]]);
  });

  it("of a fixed time ends now too, and a fixed time still ahead stays", async () => {
    const fixed = await createTodo({ title: "Call" });
    await schedule(fixed, { fixedStart: at(MONDAY, "09:00"), fixedDurationMin: 60 });
    const later = await createTodo({ title: "Later call" });
    await schedule(later, { fixedStart: at(MONDAY, "14:00"), fixedDurationMin: 60 });
    const work = await planned("Work", { estimateMin: 60 });
    expect(await plan(fixed, work)).toEqual([["04 09:00-10:00"], ["04 10:00-11:00"]]);
    vi.setSystemTime(new Date(at(MONDAY, "09:18")));
    await mark((await blocksOf(fixed))[0]!, 60);
    await mark((await blocksOf(later))[0]!, 60);
    expect(await plan(fixed, work, later)).toEqual([["04 09:00-09:20"], ["04 09:20-10:20"], ["04 14:00-15:00"]]);
  });
});

/** An event of Google's, which comes and goes with no row in the calendar's log. */
const google = (from: string, to: string) => {
  h.db.prepare(`INSERT INTO calendar_external_events (owner, calendar_id, event_id, title, "start", "end", all_day, busy, organizer_self, attendee_count, editable, etag, updated)
    VALUES ('@operator', 'cal', 'g1', 'Meeting', ?, ?, 0, 1, 0, 0, 0, '', '')`).run(at(MONDAY, from), at(MONDAY, to));
  h.repair.run("@operator");
  return () => {
    h.db.prepare("DELETE FROM calendar_external_events WHERE event_id = 'g1'").run();
    h.repair.run("@operator");
  };
};

describe("a Todo closed while its block is under way", () => {
  it("ends the block, and the work after it moves up; opened again, the plan goes back", async () => {
    const { ids } = await morning();
    await close(ids[0], "done");
    vi.setSystemTime(new Date(at(MONDAY, "09:18").replace(":00.000Z", ":02.000Z")));
    expect(await plan(...ids)).toEqual(MOVED_UP);
    vi.setSystemTime(new Date(at(MONDAY, "09:19")));
    await close(ids[0], "backlog");
    expect(await plan(...ids)).toEqual(AS_IT_WAS);
  });

  it.each([["opened again", {}], ["its close undone", { undoClose: true }]])("%s, goes back even when a repair comes first", async (_, how) => {
    const { ids } = await morning();
    await close(ids[0], "done");
    vi.setSystemTime(new Date(at(MONDAY, "09:18").replace(":00.000Z", ":02.000Z")));
    expect(await plan(...ids)).toEqual(MOVED_UP);
    vi.setSystemTime(new Date(at(MONDAY, "09:19")));
    await close(ids[0], "backlog", how);
    // Before the put-back has had its turn, as a repair already waiting can be.
    h.repair.run("@operator");
    expect(await plan(...ids)).toEqual(AS_IT_WAS);
  });

  it("opened again, gives back only what closing it moved, and not what the calendar did later", async () => {
    const cancel = google("10:00", "10:50");
    const ids = [await planned("First", { estimateMin: 60 }), await planned("Second", { estimateMin: 60 }), await planned("Third", { estimateMin: 60 })];
    expect(await plan(...ids)).toEqual([["04 09:00-10:00"], ["04 11:00-12:00"], ["04 12:00-13:00"]]);
    vi.setSystemTime(new Date(at(MONDAY, "08:10")));
    await close(ids[2]!, "done");
    vi.setSystemTime(new Date(at(MONDAY, "08:10").replace(":00.000Z", ":02.000Z")));
    expect(await plan(ids[2]!)).toEqual([["04 12:00-13:00"]]);
    vi.setSystemTime(new Date(at(MONDAY, "08:20")));
    cancel();
    expect(await plan(ids[1]!)).toEqual([["04 10:00-11:00"]]);
    vi.setSystemTime(new Date(at(MONDAY, "08:30")));
    await close(ids[2]!, "backlog");
    expect(await plan(...ids)).toEqual([["04 09:00-10:00"], ["04 10:00-11:00"], ["04 12:00-13:00"]]);
  });
});

describe("events, busy time and Todos", () => {
  const event = async (from: string, to: string): Promise<string> =>
    (await expectStatus(call("POST", "/api/calendar/busy", { kind: "event", title: "Visit", start: at(MONDAY, from), end: at(MONDAY, to) }), 201)).busy.id;

  it("plans around an event added, and fills its time when it goes", async () => {
    const { ids } = await morning();
    const id = await event("10:00", "10:50");
    expect(await plan(ids[0], ids[2])).toEqual([["04 09:00-10:00"], ["04 11:00-12:00"]]);
    expect((await plan(ids[1]))[0]![0]).toBe("04 12:00-13:00");
    await expectStatus(call("DELETE", `/api/calendar/busy/${id}`, {}, sized), 200);
    const [second, third] = await plan(ids[1], ids[2]);
    expect([...second!, ...third!].sort()).toEqual(["04 10:00-11:00", "04 11:00-12:00"]);
  });

  it("fills what an event gives up when it is made shorter or moved", async () => {
    const id = await event("09:00", "10:50");
    const work = await planned("Work", { estimateMin: 60 });
    expect(await plan(work)).toEqual([["04 11:00-12:00"]]);
    await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { end: at(MONDAY, "09:20") }, sized), 200);
    expect(await plan(work)).toEqual([["04 09:30-10:30"]]);
  });

  it("puts the plan back when an event added is undone", async () => {
    const { ids } = await morning();
    const id = await event("10:00", "10:50");
    await plan();
    await undo(h.db.prepare("SELECT id FROM calendar_changes WHERE entity_id = ?").pluck().get(id) as string);
    expect(await plan(...ids)).toEqual(AS_IT_WAS);
  });

  it("puts the plan back when a block placed by hand is undone", async () => {
    const { ids } = await morning();
    const other = await createTodo({ title: "By hand" });
    const { block } = await expectStatus(call("POST", "/api/calendar/blocks", { todoId: other, start: at(MONDAY, "10:00"), end: at(MONDAY, "11:00") }, sized), 201);
    expect(await plan(ids[1])).not.toEqual([AS_IT_WAS[1]]);
    await undo(h.db.prepare("SELECT id FROM calendar_changes WHERE entity_id = ?").pluck().get(block.id) as string);
    expect(await plan(...ids, other)).toEqual([...AS_IT_WAS, []]);
  });

  const changeTo = (id: string) => h.db.prepare("SELECT id FROM calendar_changes WHERE entity_id = ?").pluck().get(id) as string;

  it("undone, gives back only what the calendar did about it, and not what it did about something else later", async () => {
    const cancel = google("09:00", "10:50");
    const work = await planned("Work", { estimateMin: 60 });
    expect(await plan(work)).toEqual([["04 11:00-12:00"]]);
    // In nothing's way, so the calendar has nothing to do about it.
    const id = await event("15:00", "15:50");
    await plan();
    vi.setSystemTime(new Date(at(MONDAY, "08:10")));
    cancel();
    expect(await plan(work)).toEqual([["04 09:00-10:00"]]);
    vi.setSystemTime(new Date(at(MONDAY, "08:20")));
    await undo(changeTo(id));
    expect(await plan(work)).toEqual([["04 09:00-10:00"]]);
  });

  it("undone once the plan has moved on, has its time filled as a deleted one has", async () => {
    const cancel = google("09:00", "10:00");
    await event("10:00", "10:50");
    const work = await planned("Work", { estimateMin: 60 });
    const next = await planned("Next", { estimateMin: 60 });
    expect(await plan(work, next)).toEqual([["04 11:00-12:00"], ["04 12:00-13:00"]]);
    // Pushes work on, and Google's going then brings some of it forward: the plan from before this change is no more.
    const visit = await event("11:00", "11:50");
    expect((await plan(work, next)).flat().sort()).toEqual(["04 12:00-13:00", "04 13:00-14:00"]);
    vi.setSystemTime(new Date(at(MONDAY, "08:10")));
    cancel();
    expect((await plan(work, next)).flat()).toContain("04 09:00-10:00");
    vi.setSystemTime(new Date(at(MONDAY, "08:20")));
    await undo(changeTo(visit));
    expect((await plan(work, next)).flat().sort()).toEqual(["04 09:00-10:00", "04 11:00-12:00"]);
  });

  it("fills the time of a Todo taken off the calendar, and of one that needs less", async () => {
    const { ids } = await morning();
    await schedule(ids[1], { estimateMin: 30 });
    expect(await plan(...ids)).toEqual([["04 09:00-10:00"], ["04 10:00-10:30"], ["04 10:30-11:30"]]);
    await schedule(ids[1], { autoSchedule: false });
    expect(await plan(...ids)).toEqual([["04 09:00-10:00"], [], ["04 10:00-11:00"]]);
  });

  it("does not bring back the work a lightened day sent away", async () => {
    const high = await planned("High", { estimateMin: 420 }, { priority: 3 });
    const low = await planned("Low", { estimateMin: 60 }, { priority: 0 });
    expect((await plan(low))[0]).toEqual(["04 16:00-17:00"]);
    const { moved } = await expectStatus(call("POST", `/api/calendar/day-load/${MONDAY}/defer`, {}, sized), 200);
    expect(moved).toEqual([expect.objectContaining({ todoId: low })]);
    expect(await plan(high, low)).toEqual([["04 09:00-16:00"], ["05 09:00-10:00"]]);
    h.repair.run("@operator");
    expect((await plan(low))[0]).toEqual(["05 09:00-10:00"]);
  });

  it("starts no scheduler run to do it", async () => {
    const { first } = await morning();
    await mark(first, 60);
    await plan();
    expect(h.spawned).toEqual([]);
  });
});
