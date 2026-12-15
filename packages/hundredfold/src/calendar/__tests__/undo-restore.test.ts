import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, contextOf, emptyRuns, fireRun, resetSettings, sized, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, blocksOf, call, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, schedule, spans, type Block } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * FR-072 and FR-057: after a deleted block is put back it is where it was, and its work is planned once. An open page
 * reads the calendar straight after the delete, so by then something has been placed in its stead.
 */

const TUESDAY = "2027-01-05";
let h: RunsHarness;
let agent: Record<string, string>;

beforeAll(async () => {
  h = await startRuns({ nextTick: () => null });
  agent = { ...await asSession(h.registry.createSession({ engine: "codex", source: "web", sourceRef: "web:agent", employee: "route-worker" } as never).id), ...sized };
}, 60_000);
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  resetSettings();
});

const busy = async (from: string, to: string): Promise<string> =>
  (await expectStatus(call("POST", "/api/calendar/busy", { start: at(MONDAY, from), end: at(MONDAY, to) }), 201)).busy.id;
const pinAt = async (title: string, from: string, to: string): Promise<string> => {
  const todoId = await planned(title, { autoSchedule: false });
  return (await expectStatus(call("POST", "/api/calendar/blocks", { todoId, start: at(MONDAY, from), end: at(MONDAY, to) }), 201)).block.id;
};
const remove = (block: Block, who: Record<string, string> = sized) => expectStatus(call("DELETE", `/api/calendar/blocks/${block.id}`, {}, who), 200);
const lastChange = (id: string, where = "after IS NULL"): string =>
  h.db.prepare(`SELECT id FROM calendar_changes WHERE entity_id = ? AND ${where} ORDER BY rowid DESC`).pluck().get(id) as string;
const undo = (change: string, who: Record<string, string> = {}) => call("POST", `/api/calendar/changes/${change}/undo`, {}, who);

/**
 * A Todo whose one block is at 14:00, though the day has been free from 09:00 since it was placed. Ten minutes are kept
 * free after a meeting, so one until 13:50 leaves 14:00 as the first time.
 */
async function afternoon(fields: Record<string, unknown> = { estimateMin: 60 }): Promise<{ todoId: string; block: Block }> {
  const id = await busy("08:00", "13:50");
  const todoId = await planned("Report", fields);
  await blocksOf(todoId);
  await expectStatus(call("DELETE", `/api/calendar/busy/${id}`, {}, sized), 200);
  const [block, ...more] = await blocksOf(todoId);
  expect([spans([block!]), more]).toEqual([["04 14:00-15:00"], []]);
  return { todoId, block: block! };
}

const expectBack = async (todoId: string, block: Block): Promise<void> => {
  // Read twice: what repair does after the undo must leave it there.
  for (let read = 0; read < 2; read++) {
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ id: block.id, start: block.start, end: block.end, pinned: false })]);
    h.repair.run("@operator");
  }
};

describe("a deleted block put back", () => {
  it.each([["its owner", () => ({})], ["an employee", () => agent]])("by %s is where it was, and what was placed in its stead goes", async (_who, who) => {
    const { todoId, block } = await afternoon();
    await remove(block, { ...sized, ...who() });
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-10:00"]);
    await expectStatus(undo(lastChange(block.id), who()), 200);
    await expectBack(todoId, block);
  });

  it("is where it was when its replacement is in the same place, or there is none yet", async () => {
    const todoId = await planned("Report", { estimateMin: 60 });
    const [block] = await blocksOf(todoId);
    await remove(block!);
    expect(spans(await blocksOf(todoId))).toEqual(spans([block!]));
    await expectStatus(undo(lastChange(block!.id)), 200);
    await expectBack(todoId, block!);
    await remove(block!);
    await expectStatus(undo(lastChange(block!.id)), 200);
    await expectBack(todoId, block!);
  });

  it("takes the place of its own minutes only, when more work has been planned since", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    await schedule(todoId, { estimateMin: 120 });
    const [first, second] = await blocksOf(todoId);
    expect(spans([first!, second!])).toEqual(["04 09:00-10:00", "04 10:00-11:00"]);
    await expectStatus(undo(lastChange(block.id)), 200);
    const now = await blocksOf(todoId);
    expect(now.map((one) => [one.id, ...spans([one])])).toEqual([[first!.id, "04 09:00-10:00"], [block.id, "04 14:00-15:00"]]);
  });

  it("takes the place of what is where it was first, and leaves what was planned later alone", async () => {
    const todoId = await planned("Report", { estimateMin: 60 });
    const [block] = await blocksOf(todoId);
    await remove(block!);
    await schedule(todoId, { estimateMin: 120 });
    const [, second] = await blocksOf(todoId);
    await expectStatus(undo(lastChange(block!.id)), 200);
    expect((await blocksOf(todoId)).map((one) => one.id)).toEqual([block!.id, second!.id]);
  });

  it("leaves the Todo's other blocks, planned before it was removed, where they are", async () => {
    const meetings = [await busy("08:00", "13:50"), await busy("15:00", "15:40")];
    const todoId = await planned("Report", { estimateMin: 120 });
    const [block, later] = await blocksOf(todoId);
    expect(spans([block!, later!])).toEqual(["04 14:00-15:00", "04 15:50-16:50"]);
    for (const id of meetings) await expectStatus(call("DELETE", `/api/calendar/busy/${id}`, {}, sized), 200);
    await remove(block!);
    expect((await blocksOf(todoId))[0]!.start).toBe(at(MONDAY, "09:00"));
    await expectStatus(undo(lastChange(block!.id)), 200);
    expect((await blocksOf(todoId)).map((one) => one.id)).toEqual([block!.id, later!.id]);
  });

  it("moves another Todo's block that may move, which is placed again", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    const morning = await busy("08:00", "13:50");
    const other = await planned("Filler", { estimateMin: 60 });
    expect(spans([...await blocksOf(todoId), ...await blocksOf(other)]).sort()).toEqual(["04 14:00-15:00", "04 15:00-16:00"]);
    await expectStatus(call("DELETE", `/api/calendar/busy/${morning}`, {}, sized), 200);
    await expectStatus(undo(lastChange(block.id)), 200);
    await expectBack(todoId, block);
    const [moved, ...more] = await blocksOf(other);
    expect([more, moved!.end > block.start && moved!.start < block.end]).toEqual([[], false]);
  });

  it("is planned once however often it is taken away and put back", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    const [first] = await blocksOf(todoId);
    await remove(first!);
    await blocksOf(todoId);
    for (let round = 0; round < 2; round++) {
      await expectStatus(undo(lastChange(block.id)), 200);
      await expectBack(todoId, block);
      await expectStatus(undo(lastChange(block.id, "before IS NULL")), 200);
      expect(await blocksOf(todoId)).toHaveLength(1);
    }
    // The replacement somebody deleted in between can be put back as well, for whatever stands there now.
    await expectStatus(undo(lastChange(first!.id)), 200);
    await expectBack(todoId, first!);
  });

  it("goes back pinned if it was, over nothing that stays put, and the work placed since goes", async () => {
    const { todoId, block } = await afternoon();
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block.id}`, { pinned: true }, sized), 200);
    await remove(block);
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-10:00"]);
    const meeting = await busy("14:30", "15:00");
    const reply = await undo(lastChange(block.id));
    expect([reply.status, reply.body.code, reply.body.error]).toEqual([409, "calendar_block_no_room", expect.stringMatching(/meeting or busy time/i)]);
    await expectStatus(call("DELETE", `/api/calendar/busy/${meeting}`, {}, sized), 200);
    await expectStatus(undo(lastChange(block.id)), 200);
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ id: block.id, start: block.start, pinned: true })]);
  });

  it("goes back as the record it was when it was over before it was removed", async () => {
    const { todoId, block } = await afternoon();
    vi.setSystemTime(new Date(at(MONDAY, "15:30")));
    await readCalendar();
    await remove(block);
    const others = (await blocksOf(todoId)).map((one) => one.id);
    await expectStatus(undo(lastChange(block.id)), 200);
    expect((await blocksOf(todoId)).map((one) => one.id).sort()).toEqual([...others, block.id].sort());
  });

  it("has no place of its own afterwards: with less work left, the latest block still goes first", async () => {
    const { todoId, block } = await afternoon({ estimateMin: 60 });
    await remove(block);
    await schedule(todoId, { estimateMin: 120 });
    await blocksOf(todoId);
    await expectStatus(undo(lastChange(block.id)), 200);
    const [early, late] = await blocksOf(todoId);
    expect(late!.id).toBe(block.id);
    await schedule(todoId, { estimateMin: 60 });
    expect((await blocksOf(todoId)).map((one) => one.id)).toEqual([early!.id]);
  });

  it("goes back on a calendar that is turned off, and moves nothing that would not be placed again", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    const other = await planned("Filler", { estimateMin: 60 });
    const theirs = (await blocksOf(other)).map((one) => one.id);
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    h.db.prepare('UPDATE calendar_work_blocks SET "start" = ?, "end" = ? WHERE todo_id = ?').run(block.start, block.end, other);
    await busy("14:30", "15:00");
    const stored = (id: string) => h.db.prepare('SELECT id FROM calendar_work_blocks WHERE todo_id = ? ORDER BY "start"').pluck().all(id);
    try {
      await expectStatus(undo(lastChange(block.id)), 200);
      expect([stored(todoId), stored(other)]).toEqual([[block.id], theirs]);
    } finally {
      await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    }
  });

  type Refused = { todoId: string; block: Block };
  it.each<[string, (made: Refused) => Promise<unknown>, RegExp]>([
    ["another block that stays put is there", () => pinAt("Call", "14:30", "15:30"), /another block/i],
    ["a meeting is there", () => busy("14:00", "14:30"), /meeting or busy time/i],
    ["its owner is off then", () => expectStatus(call("PUT", `/api/calendar/overrides/${MONDAY}`, { kind: "off" }), 200), /taken off/i],
    ["the Todo may not start before the next day", ({ todoId }) => startOn(todoId, TUESDAY), /start date/i],
    ["its time has passed", async () => void vi.setSystemTime(new Date(at(MONDAY, "15:00"))), /past|passed/i],
    ["what took its place has begun", async () => void vi.setSystemTime(new Date(at(MONDAY, "09:30"))), /already planned/i],
    ["a person has pinned what took its place", async ({ todoId }) => {
      const [stand] = await blocksOf(todoId);
      await expectStatus(call("PATCH", `/api/calendar/blocks/${stand!.id}`, { pinned: true }, sized), 200);
    }, /planned/i],
    ["some of what took its place is done", async ({ todoId }) => {
      const [stand] = await blocksOf(todoId);
      await expectStatus(call("PATCH", `/api/calendar/blocks/${stand!.id}`, { doneMin: 30 }, sized), 200);
    }, /planned|less/i],
  ])("is refused with the reason, and changes nothing, when %s", async (_why, happens, reason) => {
    const made = await afternoon();
    await remove(made.block);
    await readCalendar();
    await happens(made);
    const before = (await readCalendar()).blocks;
    const reply = await undo(lastChange(made.block.id));
    expect([reply.status, reply.body.error]).toEqual([409, expect.stringMatching(reason)]);
    expect((await readCalendar()).blocks).toEqual(before);
  });
});

async function startOn(todoId: string, day: string): Promise<void> {
  const { workItem } = await expectStatus(call("GET", `/api/work-items/${todoId}`), 200);
  await expectStatus(call("PATCH", `/api/work-items/${todoId}`, { expectedVersion: workItem.version, startAt: day }), 200);
}

describe("a scheduler run undone", () => {
  const undoRun = (id: string) => expectStatus(call("POST", `/api/calendar/runs/${id}/undo`, {}, sized), 200);
  const previewUndo = (id: string) => expectStatus(call("GET", `/api/calendar/runs/${id}/undo`), 200);

  async function applied(changes: unknown[]): Promise<string> {
    const run = await fireRun(h);
    await contextOf(run.sessionId);
    await submitAs(run.sessionId, { changes, summary: "Planned the day." });
    return run.runId;
  }

  it("puts a block it removed back where it was, with its work planned once", async () => {
    const { todoId, block } = await afternoon();
    const run = await applied([{ op: "remove", todoId, blockId: block.id, why: "Not today" }]);
    expect(await blocksOf(todoId)).toHaveLength(1);
    expect((await undoRun(run)).notRestored).toEqual([]);
    expect(spans(await blocksOf(todoId))).toEqual(["04 14:00-15:00"]);
  });

  it("puts a block back for the work a smaller estimate had taken away with it", async () => {
    const { todoId, block } = await afternoon({ estimateMin: 60, estimateKind: "suggested" });
    const run = await applied([
      { op: "estimate", todoId, estimateMin: 30, why: "Smaller" }, { op: "remove", todoId, blockId: block.id, why: "Not today" },
    ]);
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-09:30"]);
    for (const answer of [await previewUndo(run), await undoRun(run)]) expect(answer.notRestored).toEqual([]);
    expect(spans(await blocksOf(todoId))).toEqual(["04 14:00-15:00"]);
  });

  it("does not put a block back at a time that has passed since", async () => {
    const { todoId, block } = await afternoon();
    const run = await applied([{ op: "remove", todoId, blockId: block.id, why: "Not today" }]);
    vi.setSystemTime(new Date(at(MONDAY, "15:00")));
    for (const answer of [await previewUndo(run), await undoRun(run)]) {
      expect([answer.restored, answer.notRestored]).toEqual([[], [expect.objectContaining({ op: "remove", reason: "Its time has passed" })]]);
    }
  });

  it("leaves a moved block where the run put it when its old time is taken", async () => {
    const { todoId, block } = await afternoon();
    const run = await applied([{ op: "move", todoId, blockId: block.id, start: at(TUESDAY, "11:00"), end: at(TUESDAY, "12:00"), why: "Later" }]);
    await busy("14:30", "15:00");
    for (const answer of [await previewUndo(run), await undoRun(run)]) {
      expect([answer.restored, answer.notRestored]).toEqual([[], [expect.objectContaining({ op: "move", reason: expect.stringMatching(/meeting or busy time/i) })]]);
    }
    expect((await blocksOf(todoId)).map((one) => [one.id, ...spans([one])])).toEqual([[block.id, "05 11:00-12:00"]]);
  });

  it("says which block could not go back, and why, before it is done and after, and puts the rest back", async () => {
    const { todoId, block } = await afternoon();
    const other = await planned("Other", { estimateMin: 60 });
    const [second] = await blocksOf(other);
    const run = await applied([
      { op: "remove", todoId, blockId: block.id, why: "Not today" },
      { op: "move", todoId: other, blockId: second!.id, start: at(TUESDAY, "11:00"), end: at(TUESDAY, "12:00"), why: "Later" },
    ]);
    await startOn(todoId, TUESDAY);
    const told = await previewUndo(run);
    const done = await undoRun(run);
    for (const answer of [told, done]) {
      expect(answer.restored).toEqual([expect.objectContaining({ op: "move", todoId: other })]);
      expect(answer.notRestored).toEqual([expect.objectContaining({ op: "remove", todoId, reason: expect.stringMatching(/start date/i) })]);
    }
    expect(spans(await blocksOf(other))).toEqual(spans([second!]));
    const left = await blocksOf(todoId);
    expect([left.length, left[0]!.start >= at(TUESDAY, "00:00")]).toEqual([1, true]);
  });
});
