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
/**
 * Auto-schedule off as it was before its blocks went with it: the Todo keeps its unpinned blocks, as one from an earlier
 * version does, and nothing would plan its work again.
 */
const leftOff = (todoId: string): void => void h.db.prepare("UPDATE todo_schedule SET auto_schedule = 0 WHERE todo_id = ?").run(todoId);
const remove = (block: Block, who: Record<string, string> = sized) => expectStatus(call("DELETE", `/api/calendar/blocks/${block.id}`, {}, who), 200);
const lastChange = (id: string, where = "after IS NULL"): string =>
  h.db.prepare(`SELECT id FROM calendar_changes WHERE entity_id = ? AND ${where} ORDER BY rowid DESC`).pluck().get(id) as string;
const undo = (change: string, who: Record<string, string> = {}) => call("POST", `/api/calendar/changes/${change}/undo`, {}, who);

/**
 * Take busy time away with nothing moving up into it, so blocks stand where these tests want them with earlier time free: as when
 * the gateway has restarted since, or a run chose their times (`fill-gap.test.ts` is about the time being filled).
 */
function openUp(...busyIds: string[]): void {
  for (const id of busyIds) h.db.prepare("DELETE FROM calendar_busy_blocks WHERE id = ?").run(id);
  h.repair.settle("@operator");
}

/**
 * A Todo whose one block is at 14:00, though the day has been free from 09:00 since it was placed. Ten minutes are kept
 * free after a meeting, so one until 13:50 leaves 14:00 as the first time.
 */
async function afternoon(fields: Record<string, unknown> = { estimateMin: 60 }): Promise<{ todoId: string; block: Block }> {
  const id = await busy("08:00", "13:50");
  const todoId = await planned("Report", fields);
  await blocksOf(todoId);
  openUp(id);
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
  it.each([["its owner", () => ({})], ["an agent", () => agent]])("by %s is where it was, and what was placed in its stead goes", async (_who, who) => {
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
    expect(now.map((one) => [one.id, ...spans([one])])).toEqual([[second!.id, "04 10:00-11:00"], [block.id, "04 14:00-15:00"]]);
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
    openUp(...meetings);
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
    // Read twice: its work is planned already, and what repair does after the undo must leave the record there.
    for (let read = 0; read < 2; read++) {
      expect((await blocksOf(todoId)).map((one) => one.id).sort()).toEqual([...others, block.id].sort());
      h.repair.run("@operator");
    }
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

const ids = (blocks: readonly Block[]): string[] => blocks.map((block) => block.id).sort();
const place = (block: Block, from: string, to: string) =>
  h.db.prepare('UPDATE calendar_work_blocks SET "start" = ?, "end" = ? WHERE id = ?').run(at(MONDAY, from), at(MONDAY, to), block.id);

/** Two blocks of one Todo, at 14:00 and 15:50, with the day free from 09:00 since. */
async function twoBlocks(): Promise<{ todoId: string; first: Block; second: Block }> {
  const meetings = [await busy("08:00", "13:50"), await busy("15:00", "15:40")];
  const todoId = await planned("Report", { estimateMin: 120 });
  const [first, second] = await blocksOf(todoId);
  expect(spans([first!, second!])).toEqual(["04 14:00-15:00", "04 15:50-16:50"]);
  openUp(...meetings);
  return { todoId, first: first!, second: second! };
}

describe("several deleted blocks of one Todo put back", () => {
  it.each([
    // The second had moved up into the morning when it was deleted, the first's time having gone to what stood in for it.
    ["in the order they went", [0, 1], true, ["04 09:00-10:00", "04 14:00-15:00"]],
    ["in the other order", [1, 0], true, ["04 14:00-15:00", "04 15:50-16:50"]],
    ["in the order they went, with no look between", [0, 1], false, ["04 14:00-15:00", "04 15:50-16:50"]],
    ["in the other order, with no look between", [1, 0], false, ["04 14:00-15:00", "04 15:50-16:50"]],
  ] as const)("%s are all back, and nothing stands in for them", async (_how, order, looks, back) => {
    const { todoId, first, second } = await twoBlocks();
    for (const block of [first, second]) {
      await remove(block);
      if (looks) await blocksOf(todoId);
    }
    const blocks = [first, second];
    for (const index of order) await expectStatus(undo(lastChange(blocks[index]!.id)), 200);
    for (let read = 0; read < 2; read++) {
      expect(spans(await blocksOf(todoId))).toEqual(back);
      expect(ids(await blocksOf(todoId))).toEqual(ids(blocks));
      h.repair.run("@operator");
    }
  });

  it("are back when the calendar had stretched another of the Todo's blocks over the work, and added none", async () => {
    const meetings = [await busy("08:00", "13:50"), await busy("16:15", "17:00")];
    const todoId = await planned("Report", { estimateMin: 145 });
    const [block, rest] = await blocksOf(todoId);
    expect(spans([block!, rest!])).toEqual(["04 14:00-16:15", "04 17:10-17:20"]);
    openUp(...meetings);
    await remove(block!);
    expect((await blocksOf(todoId)).map((one) => [one.id, ...spans([one])])).toEqual([[rest!.id, "04 09:00-11:25"]]);
    await expectStatus(undo(lastChange(block!.id)), 200);
    for (let read = 0; read < 2; read++) {
      const now = await blocksOf(todoId);
      expect(now).toContainEqual(expect.objectContaining({ id: block!.id, start: block!.start, end: block!.end }));
      expect(now.reduce((sum, one) => sum + (Date.parse(one.end) - Date.parse(one.start)) / 60_000, 0)).toBe(145);
      h.repair.run("@operator");
    }
  });

  it("by an agent are too", async () => {
    const { todoId, first, second } = await twoBlocks();
    for (const block of [first, second]) {
      await remove(block, agent);
      await blocksOf(todoId);
    }
    for (const block of [first, second]) await expectStatus(undo(lastChange(block.id)), 200);
    expect(ids(await blocksOf(todoId))).toEqual(ids([first, second]));
  });

  it("leave what stands in for one still deleted", async () => {
    const { todoId, first, second } = await twoBlocks();
    await remove(first);
    const stand = (await blocksOf(todoId)).find((one) => one.id !== second.id);
    await remove(second);
    await blocksOf(todoId);
    await expectStatus(undo(lastChange(second.id)), 200);
    expect(ids(await blocksOf(todoId))).toEqual(ids([stand!, second]));
  });

  it("are too when what stands in for the other is where this one was", async () => {
    const { todoId, first, second } = await twoBlocks();
    await remove(first);
    const early = (await blocksOf(todoId)).find((one) => one.id !== second.id);
    // The second had moved up when the first went: here it is where it was, and what stands in for the first is in the morning.
    place(early!, "09:00", "10:00");
    place(second, "15:50", "16:50");
    h.repair.settle("@operator");
    await remove(second);
    const late = (await blocksOf(todoId)).find((one) => one.id !== early!.id)!;
    place(late, "14:00", "15:00");
    await expectStatus(undo(lastChange(first.id)), 200);
    expect(ids(await blocksOf(todoId))).toEqual(ids([early!, first]));
    await expectStatus(undo(lastChange(second.id)), 200);
    expect(ids(await blocksOf(todoId))).toEqual(ids([first, second]));
  });

  it("say why a short one can't go back while more of the work is still to be placed, and it can once it is", async () => {
    const meetings = [await busy("08:00", "13:50"), await busy("16:15", "17:00")];
    const todoId = await planned("Report", { estimateMin: 145 });
    const [long, short] = await blocksOf(todoId);
    expect(spans([long!, short!])).toEqual(["04 14:00-16:15", "04 17:10-17:20"]);
    openUp(...meetings);
    await remove(short!);
    await remove(long!);
    await blocksOf(todoId);
    const reply = await undo(lastChange(short!.id));
    expect([reply.status, reply.body.error]).toEqual([409, expect.stringMatching(/smallest block is now/)]);
    for (const block of [long!, short!]) await expectStatus(undo(lastChange(block.id)), 200);
    expect(ids(await blocksOf(todoId))).toEqual(ids([long!, short!]));
  });

  it("stay when what stood in for one of them, deleted too, is asked for as well: that is refused", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    const [stand] = await blocksOf(todoId);
    await remove(stand!);
    await blocksOf(todoId);
    await expectStatus(undo(lastChange(block.id)), 200);
    const reply = await undo(lastChange(stand!.id));
    expect([reply.status, reply.body.error]).toEqual([409, expect.stringMatching(/already planned/i)]);
    await expectBack(todoId, block);
  });

  it("do not push each other aside, whichever Todo they are of", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    await blocksOf(todoId);
    const other = await planned("Other", { estimateMin: 60 });
    const [theirs] = await blocksOf(other);
    await remove(theirs!);
    // As if it had been there, and gone, since.
    h.db.prepare("UPDATE calendar_changes SET before = json_set(before, '$.start', ?, '$.end', ?) WHERE id = ?").run(block.start, block.end, lastChange(theirs!.id));
    await expectStatus(undo(lastChange(theirs!.id)), 200);
    const reply = await undo(lastChange(block.id));
    expect([reply.status, reply.body.error]).toEqual([409, expect.stringMatching(/another block/i)]);
    expect(ids(await blocksOf(other))).toEqual([theirs!.id]);
  });
});

describe("work that nothing would plan again", () => {
  it("of another Todo is left where it is, and the undo refused", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    await blocksOf(todoId);
    const other = await planned("Other", { estimateMin: 60 });
    const [theirs] = await blocksOf(other);
    leftOff(other);
    place(theirs!, "14:00", "15:00");
    const before = (await readCalendar()).blocks;
    const reply = await undo(lastChange(block.id));
    expect([reply.status, reply.body.error]).toEqual([409, expect.stringMatching(/another block/i)]);
    expect((await readCalendar()).blocks).toEqual(before);
  });

  it("of the same Todo is not taken for more than the block brings back", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    await schedule(todoId, { estimateMin: 120, noChunks: true });
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-11:00"]);
    leftOff(todoId);
    const before = (await readCalendar()).blocks;
    const reply = await undo(lastChange(block.id));
    expect([reply.status, reply.body.error]).toEqual([409, expect.stringMatching(/already planned/i)]);
    expect((await readCalendar()).blocks).toEqual(before);
  });

  it("stays beside the block when there is work for both", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    const [stand] = await blocksOf(todoId);
    leftOff(todoId);
    await schedule(todoId, { estimateMin: 120 });
    await expectStatus(undo(lastChange(block.id)), 200);
    expect(ids(await blocksOf(todoId))).toEqual(ids([stand!, block]));
  });

  it.each([
    ["has a fixed time", (id: string) => schedule(id, { fixedStart: at(TUESDAY, "09:00"), fixedDurationMin: 60 })],
    ["is closed", async (id: string) => void h.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(id)],
  ])("makes way all the same when its Todo %s, which takes it away anyhow", async (_why, happens) => {
    const { todoId, block } = await afternoon();
    await remove(block);
    await blocksOf(todoId);
    const other = await planned("Other", { estimateMin: 60 });
    const [theirs] = await blocksOf(other);
    leftOff(other);
    place(theirs!, "14:00", "15:00");
    await happens(other);
    await expectStatus(undo(lastChange(block.id)), 200);
    await expectBack(todoId, block);
  });

  it("still makes way for a block that brings back as much", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    await blocksOf(todoId);
    leftOff(todoId);
    await expectStatus(undo(lastChange(block.id)), 200);
    await expectBack(todoId, block);
  });
});

describe("a block with work marked done on it", () => {
  const markDone = (block: Block, doneMin: number) => expectStatus(call("PATCH", `/api/calendar/blocks/${block.id}`, { doneMin }, sized), 200);

  it("does not make way, whoever's it is", async () => {
    const { todoId, block } = await afternoon();
    await remove(block);
    await blocksOf(todoId);
    const other = await planned("Other", { estimateMin: 60 });
    const [theirs] = await blocksOf(other);
    await markDone(theirs!, 30);
    place(theirs!, "14:00", "15:00");
    const reply = await undo(lastChange(block.id));
    expect([reply.status, reply.body.error]).toEqual([409, expect.stringMatching(/another block/i)]);
    expect(await blocksOf(other)).toContainEqual(expect.objectContaining({ id: theirs!.id, doneMin: 30 }));
  });

  it("takes the place of no more than was left to do in it", async () => {
    const { todoId, block } = await afternoon();
    await markDone(block, 30);
    await remove(block);
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-09:30"]);
    await schedule(todoId, { estimateMin: 90 });
    const [, later] = await blocksOf(todoId);
    expect(spans([later!])).toEqual(["04 09:30-10:00"]);
    // More is planned now than there is work, and nothing but the undo would take any of it away.
    leftOff(todoId);
    await schedule(todoId, { estimateMin: 60 });
    await expectStatus(undo(lastChange(block.id)), 200);
    expect((await blocksOf(todoId)).map((one) => [one.id, one.doneMin])).toEqual([[later!.id, 0], [block.id, 30]]);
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

  it("leaves the block the calendar gave a Todo after it, once that Todo is done", async () => {
    const { todoId, block } = await afternoon();
    const run = await applied([{ op: "remove", todoId, blockId: block.id, why: "Not today" }]);
    const [again] = await blocksOf(todoId);
    expect(again!.id).not.toBe(block.id);
    (await import("../../work-items/transitions.js")).transition(todoId, "done", "operator", { human: true, manual: true });
    expect((await undoRun(run)).notRestored).toEqual([expect.objectContaining({ op: "remove", reason: "The Todo is closed" })]);
    expect((await blocksOf(todoId)).map(({ id }) => id)).toEqual([again!.id]);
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
    // Set with nothing moving up into the time its Todo then gives up, which would be a change to the other's block since the run.
    h.db.prepare("INSERT INTO work_item_start_dates (work_item_id, start_at) VALUES (?, ?)").run(todoId, at(TUESDAY, "00:00"));
    h.repair.settle("@operator");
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

  it("and a delete of another of the Todo's blocks, in either order, are both back with nothing standing in", async () => {
    for (const runFirst of [true, false]) {
      const { todoId, first, second } = await twoBlocks();
      await remove(second);
      await blocksOf(todoId);
      const run = await applied([{ op: "remove", todoId, blockId: first.id, why: "Not today" }]);
      await blocksOf(todoId);
      if (runFirst) expect((await undoRun(run)).notRestored).toEqual([]);
      await expectStatus(undo(lastChange(second.id)), 200);
      if (!runFirst) expect((await undoRun(run)).notRestored).toEqual([]);
      for (let read = 0; read < 2; read++) {
        expect(spans(await blocksOf(todoId))).toEqual(["04 14:00-15:00", "04 15:50-16:50"]);
        h.repair.run("@operator");
      }
      emptyCalendar(h.db);
      emptyRuns(h);
    }
  });

  it("does not put a block over one that nothing would plan again", async () => {
    const { todoId, block } = await afternoon();
    const other = await planned("Other", { estimateMin: 60 });
    const [theirs] = await blocksOf(other);
    const run = await applied([{ op: "remove", todoId, blockId: block.id, why: "Not today" }]);
    await blocksOf(todoId);
    leftOff(other);
    place(theirs!, "14:00", "15:00");
    for (const answer of [await previewUndo(run), await undoRun(run)]) {
      expect(answer.notRestored).toEqual([expect.objectContaining({ op: "remove", reason: expect.stringMatching(/another block/i) })]);
    }
    expect((await blocksOf(other)).map((one) => [one.id, ...spans([one])])).toEqual([[theirs!.id, "04 14:00-15:00"]]);
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-10:00"]);
  });

  it("leaves what stands in for a block it can't put back, when nothing would plan that work again", async () => {
    const { todoId, block } = await afternoon();
    const run = await applied([{ op: "remove", todoId, blockId: block.id, why: "Not today" }]);
    const stood = await blocksOf(todoId);
    // Auto-schedule left off by an earlier version: its block stays under a meeting now (plan call C63), but none goes back there.
    leftOff(todoId);
    await busy("14:30", "15:00");
    for (const answer of [await previewUndo(run), await undoRun(run)]) {
      expect(answer.notRestored).toEqual([expect.objectContaining({ op: "remove", reason: expect.stringMatching(/meeting or busy time/i) })]);
    }
    expect(ids(await blocksOf(todoId))).toEqual(ids(stood));
  });

  it("puts two blocks it swapped back in each other's place, and neither is taken away for the other", async () => {
    const todos = [await planned("One", { estimateMin: 60 }), await planned("Two", { estimateMin: 60 })];
    const was = [(await blocksOf(todos[0]!))[0]!, (await blocksOf(todos[1]!))[0]!];
    const run = await applied(was.map((block, index) => {
      const { start, end } = was[1 - index]!;
      return { op: "move", todoId: block.todoId, blockId: block.id, start, end, why: "Swapped" };
    }));
    const placed = async () => [...await blocksOf(todos[0]!), ...await blocksOf(todos[1]!)].map(({ id, start }) => [id, start]);
    expect(await placed()).toEqual([[was[0]!.id, was[1]!.start], [was[1]!.id, was[0]!.start]]);
    expect((await undoRun(run)).notRestored).toEqual([]);
    expect(await placed()).toEqual(was.map(({ id, start }) => [id, start]));
  });

  it("takes away what stood in for a block it puts back, though nothing would plan that work again", async () => {
    const { todoId, block } = await afternoon();
    const run = await applied([{ op: "remove", todoId, blockId: block.id, why: "Not today" }]);
    await blocksOf(todoId);
    leftOff(todoId);
    expect((await undoRun(run)).notRestored).toEqual([]);
    expect(spans(await blocksOf(todoId))).toEqual(["04 14:00-15:00"]);
  });

  it("leaves what stands in for a block somebody deleted, when it moves another back", async () => {
    const { todoId, first, second } = await twoBlocks();
    await remove(second);
    const [stand] = await blocksOf(todoId);
    const run = await applied([{ op: "move", todoId, blockId: first.id, start: at(TUESDAY, "11:00"), end: at(TUESDAY, "12:00"), why: "Later" }]);
    leftOff(todoId);
    expect((await undoRun(run)).notRestored).toEqual([]);
    expect((await blocksOf(todoId)).map((one) => [one.id, ...spans([one])])).toEqual([[stand!.id, "04 09:00-10:00"], [first.id, "04 14:00-15:00"]]);
  });

  it.each([["earlier", "09:00", "10:00"], ["later", "16:00", "17:00"]])("leaves a block that was put back since, %s than its own", async (_when, from, to) => {
    const { todoId, block } = await afternoon();
    const run = await applied([{ op: "remove", todoId, blockId: block.id, why: "Not today" }]);
    place((await blocksOf(todoId))[0]!, from, to);
    const [stand] = await blocksOf(todoId);
    await remove(stand!);
    await blocksOf(todoId);
    await expectStatus(undo(lastChange(stand!.id)), 200);
    for (const answer of [await previewUndo(run), await undoRun(run)]) {
      expect(answer.notRestored).toEqual([expect.objectContaining({ op: "remove", reason: expect.stringMatching(/already planned/i) })]);
    }
    expect((await blocksOf(todoId)).map((one) => [one.id, ...spans([one])])).toEqual([[stand!.id, `04 ${from}-${to}`]]);
  });
});
