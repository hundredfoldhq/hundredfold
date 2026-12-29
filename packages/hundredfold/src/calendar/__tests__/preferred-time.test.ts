import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, blocksOf, call, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, schedule, settle, spans, startCalendar, stopCalendar } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";

/**
 * A Todo's preferred time (plan call G10.5): a time of day the placer aims for and may move from. What the routes take and refuse,
 * the one-or-the-other rule with a fixed time, and what the Todo and the calendar say of it.
 */

let db: Awaited<ReturnType<typeof startCalendar>>["db"];

beforeAll(async () => {
  ({ db } = await startCalendar());
}, 60_000);
afterAll(stopCalendar);
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
});

const busy = async (start: string, end: string): Promise<string> =>
  (await expectStatus(call("POST", "/api/calendar/busy", { start, end }), 201)).busy.id;
const read = async (todoId: string) => expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200);
const version = async (todoId: string): Promise<number> => (await read(todoId)).version;
const patch = async (todoId: string, fields: Record<string, unknown>) =>
  call("PATCH", `/api/work-items/${todoId}/schedule`, { expectedVersion: await version(todoId), ...fields });
const walk = (fields: Record<string, unknown> = {}) => planned("Walk the dog", { estimateMin: 30, ...fields });
const lastChange = (todoId: string): string =>
  db.prepare("SELECT id FROM calendar_changes WHERE entity = 'todo_schedule' AND entity_id = ? ORDER BY rowid DESC LIMIT 1").pluck().get(todoId) as string;

describe("setting a preferred time", () => {
  it("is read back with how far it may move, an hour unless it is said", async () => {
    const id = await walk({ preferredTime: "12:30" });
    expect(await read(id)).toMatchObject({ preferredTime: "12:30", preferredFlexMin: 60, fixedStart: null });
    await schedule(id, { preferredFlexMin: 120 });
    expect(await read(id)).toMatchObject({ preferredTime: "12:30", preferredFlexMin: 120 });
    await schedule(id, { preferredTime: "13:00" });
    expect(await read(id)).toMatchObject({ preferredTime: "13:00", preferredFlexMin: 120 });
    await schedule(id, { preferredFlexMin: 1440 });
    expect(await read(id)).toMatchObject({ preferredFlexMin: 1440 });
  });

  it("takes any time that day with no time of day, keeping the neutral clock that is never shown", async () => {
    const id = await walk();
    await schedule(id, { preferredFlexMin: 1440 });
    expect(await read(id)).toMatchObject({ preferredTime: "00:00", preferredFlexMin: 1440, fixedStart: null });
    // Moving it to a time of day names one; any time that day again, with none sent, keeps the time it has.
    await schedule(id, { preferredTime: "12:30", preferredFlexMin: 60 });
    await schedule(id, { preferredFlexMin: 1440 });
    expect(await read(id)).toMatchObject({ preferredTime: "12:30", preferredFlexMin: 1440 });
    // It lets go of a fixed time as any preferred time does.
    const fixed = await walk({ fixedStart: at("2027-01-05", "10:00"), fixedDurationMin: 30 });
    await schedule(fixed, { preferredFlexMin: 1440 });
    expect(await read(fixed)).toMatchObject({ preferredTime: "00:00", preferredFlexMin: 1440, fixedStart: null });
    // 30 minutes alone still needs a time.
    expect((await patch(await walk(), { preferredFlexMin: 30 })).status).toBe(400);
    // And the neutral clock is not made a time of day by narrowing alone; a time named with it is.
    const neutral = await walk({ preferredFlexMin: 1440 });
    const narrowed = await patch(neutral, { preferredFlexMin: 60 });
    expect(narrowed.status).toBe(400);
    expect(JSON.stringify(narrowed.body)).toContain("any time that day has none");
    expect((await patch(neutral, { preferredTime: "12:30", preferredFlexMin: 60 })).status).toBe(200);
    expect(await read(neutral)).toMatchObject({ preferredTime: "12:30", preferredFlexMin: 60 });
    // After a clear it is given again with none sent.
    await schedule(neutral, { preferredTime: null });
    await schedule(neutral, { preferredFlexMin: 1440 });
    expect(await read(neutral)).toMatchObject({ preferredTime: "00:00", preferredFlexMin: 1440 });
  });

  it("is cleared with its flex, and a Todo with none says null for both", async () => {
    const id = await walk({ preferredTime: "12:30", preferredFlexMin: 30 });
    await schedule(id, { preferredTime: null });
    expect(await read(id)).toMatchObject({ preferredTime: null, preferredFlexMin: null });
    expect(db.prepare("SELECT COUNT(*) FROM todo_preferred_time WHERE todo_id = ?").pluck().get(id)).toBe(0);
    expect(await read(await walk())).toMatchObject({ preferredTime: null, preferredFlexMin: null });
  });

  it("records the edit on the Todo and in the calendar's changes", async () => {
    const id = await walk();
    await schedule(id, { preferredTime: "12:30", preferredFlexMin: 30 });
    const change = db.prepare("SELECT before, after FROM calendar_changes WHERE id = ?").get(lastChange(id)) as { before: string; after: string };
    expect(JSON.parse(change.before)).toMatchObject({ preferredTime: null, preferredFlexMin: null });
    expect(JSON.parse(change.after)).toMatchObject({ preferredTime: "12:30", preferredFlexMin: 30 });
  });

  it.each([
    ["a time off the 5-minute step", { preferredTime: "12:32" }],
    ["a time that is not a time", { preferredTime: "25:00" }],
    ["a time that is not text", { preferredTime: 1230 }],
    ["a time with seconds", { preferredTime: "12:30:00" }],
    ["a flex that is not one of the four", { preferredTime: "12:30", preferredFlexMin: 45 }],
    ["a flex with no time", { preferredFlexMin: 60 }],
    ["a flex cleared alone", { preferredFlexMin: null }],
    ["a flex with the time cleared", { preferredTime: null, preferredFlexMin: 60 }],
    ["both a fixed time and a preferred time", { fixedStart: at("2027-01-05", "09:00"), fixedDurationMin: 30, preferredTime: "12:30" }],
  ])("refuses %s", async (_, fields) => {
    const id = await walk();
    const reply = await patch(id, fields);
    expect([reply.status, reply.body.code]).toEqual([400, "todo_invalid_patch"]);
    expect(await read(id)).toMatchObject({ preferredTime: null, preferredFlexMin: null });
  });

  it.each([
    ["with its length", { fixedStart: at("2027-01-05", "09:00"), fixedDurationMin: 30, preferredTime: "12:30" }],
    ["without one", { fixedStart: at("2027-01-05", "09:00"), preferredTime: "12:30" }],
  ])("says it is one or the other when a body has a fixed time %s and a preferred time, and writes neither", async (_, fields) => {
    const id = await walk();
    const reply = await patch(id, fields);
    expect([reply.status, reply.body.code]).toEqual([400, "todo_invalid_patch"]);
    expect(reply.body.error).toMatch(/fixed time or a preferred time, not both/);
    expect(await read(id)).toMatchObject({ fixedStart: null, fixedDurationMin: null, preferredTime: null, preferredFlexMin: null });
  });

  it("refuses a flex alone on a Todo that has none, and takes it on one that has", async () => {
    const id = await walk();
    expect((await patch(id, { preferredFlexMin: 30 })).status).toBe(400);
    await schedule(id, { preferredTime: "12:30" });
    expect((await patch(id, { preferredFlexMin: 30 })).status).toBe(200);
  });
});

describe("a preferred time and a fixed time", () => {
  it("setting a preferred time clears the fixed time, and its length", async () => {
    const id = await walk({ fixedStart: at("2027-01-05", "09:00"), fixedDurationMin: 30 });
    expect(await read(id)).toMatchObject({ fixedStart: "2027-01-05T09:00:00.000Z" });
    await schedule(id, { preferredTime: "12:30" });
    expect(await read(id)).toMatchObject({ fixedStart: null, fixedDurationMin: null, preferredTime: "12:30", preferredFlexMin: 60 });
    expect((await blocksOf(id)).map((block) => block.source)).not.toContain("fixed");
  });

  it("setting a fixed time clears the preferred time, and its flex", async () => {
    const id = await walk({ preferredTime: "12:30", preferredFlexMin: 120 });
    await schedule(id, { fixedStart: at("2027-01-05", "09:00"), fixedDurationMin: 30 });
    expect(await read(id)).toMatchObject({ fixedStart: "2027-01-05T09:00:00.000Z", preferredTime: null, preferredFlexMin: null });
    expect(db.prepare("SELECT COUNT(*) FROM todo_preferred_time WHERE todo_id = ?").pluck().get(id)).toBe(0);
  });

  it("undoing the change puts the fixed time back and the preferred time away, in one step", async () => {
    const id = await walk({ fixedStart: at("2027-01-05", "09:00"), fixedDurationMin: 30 });
    await schedule(id, { preferredTime: "12:30" });
    await expectStatus(call("POST", `/api/calendar/changes/${lastChange(id)}/undo`, {}), 200);
    expect(await read(id)).toMatchObject({ fixedStart: "2027-01-05T09:00:00.000Z", fixedDurationMin: 30, preferredTime: null, preferredFlexMin: null });
  });
});

describe("where the calendar puts it", () => {
  it("is at the time, unpinned, and the calendar says its time is the Todo's preference", async () => {
    const id = await walk({ preferredTime: "12:30" });
    const [block] = await blocksOf(id);
    expect(spans([block!])).toEqual(["04 12:30-13:00"]);
    expect(block).toMatchObject({ source: "placer", pinned: false, preferredTime: "12:30" });
    expect(block!.reason).toBe("Placed around 12:30, as the Todo prefers, in Work hours");
  });

  it("says no preferred time of a block of a Todo that may go any time that day, whatever clock it holds", async () => {
    const [block] = await blocksOf(await walk({ preferredTime: "12:30", preferredFlexMin: 1440 }));
    expect(block).not.toHaveProperty("preferredTime");
    const [other] = await blocksOf(await walk({ preferredFlexMin: 1440 }));
    expect(other).not.toHaveProperty("preferredTime");
  });

  it("says a block of a Todo with none has no preferred time", async () => {
    const [block] = await blocksOf(await walk());
    expect(block).not.toHaveProperty("preferredTime");
  });

  it("is on the next free time the day has when the window is taken, and the Todo says why", async () => {
    await busy(at(MONDAY, "11:00"), at(MONDAY, "14:00"));
    const id = await walk({ preferredTime: "12:30", preferredFlexMin: 30 });
    expect(spans(await blocksOf(id))).toEqual(["04 14:10-14:40"]);
    const line = (await read(id)).planned;
    expect(line.preferredNote).toBe("No room around 12:30 on Mon; placed at 14:10");
  });

  it.each([["pinned", "pinned = 1"], ["placed by a person", "source = 'person'"]])("says nothing of a block that is %s outside its window: it is where somebody chose", async (_, set) => {
    await busy(at(MONDAY, "11:00"), at(MONDAY, "14:00"));
    const id = await walk({ preferredTime: "12:30", preferredFlexMin: 30 });
    expect((await read(id)).planned.preferredNote).toBe("No room around 12:30 on Mon; placed at 14:10");
    db.prepare(`UPDATE calendar_work_blocks SET ${set} WHERE todo_id = ?`).run(id);
    expect((await read(id)).planned).not.toHaveProperty("preferredNote");
  });

  it("has no word to say when the block is in its window", async () => {
    const id = await walk({ preferredTime: "12:30" });
    expect((await read(id)).planned).not.toHaveProperty("preferredNote");
  });

  it("is moved to its time by the next repair when it is given one", async () => {
    const id = await walk();
    await settle();
    expect(spans(await blocksOf(id))).toEqual(["04 09:00-09:30"]);
    await schedule(id, { preferredTime: "12:30" });
    await settle();
    expect(spans(await blocksOf(id))).toEqual(["04 12:30-13:00"]);
    const again = (await readCalendar()).blocks;
    expect(again).toHaveLength(1);
  });

  it("leaves a block somebody pinned where it is", async () => {
    const id = await walk();
    await settle();
    expect(db.prepare("UPDATE calendar_work_blocks SET pinned = 1 WHERE todo_id = ?").run(id).changes).toBe(1);
    await schedule(id, { preferredTime: "12:30" });
    await settle();
    expect(spans(await blocksOf(id))).toEqual(["04 09:00-09:30"]);
  });

  it("yields to a fixed time and to busy time, which it is placed around", async () => {
    const meeting = await planned("Meeting", { fixedStart: at(MONDAY, "12:00"), fixedDurationMin: 90, autoSchedule: false });
    const id = await walk({ preferredTime: "12:30" });
    expect(spans(await blocksOf(meeting))).toEqual(["04 12:00-13:30"]);
    // 13:30 is 60 minutes after 12:30, and 11:30 is 60 before it: the earlier on a tie.
    expect(spans(await blocksOf(id))).toEqual(["04 11:30-12:00"]);
  });
});
