import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, resetSettings, sized, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, blocksOf, call, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, schedule, spans, type Block } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * Taking a change back puts the block as it was, or says why it cannot: a move by hand, a delete after the day was
 * lightened, and the sentence when the Todo's smallest block has grown since.
 */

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
});

const busy = async (from: string, to: string): Promise<string> =>
  (await expectStatus(call("POST", "/api/calendar/busy", { start: at(MONDAY, from), end: at(MONDAY, to) }), 201)).busy.id;
const pinAt = async (title: string, from: string, to: string): Promise<string> => {
  const todoId = await planned(title, { autoSchedule: false });
  await expectStatus(call("POST", "/api/calendar/blocks", { todoId, start: at(MONDAY, from), end: at(MONDAY, to) }), 201);
  return todoId;
};
const remove = (block: Block) => expectStatus(call("DELETE", `/api/calendar/blocks/${block.id}`, {}, sized), 200);
const move = (block: Block, from: string, to: string) =>
  expectStatus(call("PATCH", `/api/calendar/blocks/${block.id}`, { start: at(MONDAY, from), end: at(MONDAY, to) }, sized), 200);
const lastChange = (id: string, where = "1 = 1"): string =>
  h.db.prepare(`SELECT id FROM calendar_changes WHERE entity_id = ? AND ${where} ORDER BY rowid DESC`).pluck().get(id) as string;
const undo = (change: string) => call("POST", `/api/calendar/changes/${change}/undo`, {}, {});

describe("a move by hand taken back", () => {
  /** A block at 09:00 that was moved to 13:00 by hand. */
  async function moved(): Promise<{ todoId: string; block: Block }> {
    const todoId = await planned("Report", { estimateMin: 60 });
    const [block] = await blocksOf(todoId);
    expect(spans([block!])).toEqual(["04 09:00-10:00"]);
    await move(block!, "13:00", "14:00");
    return { todoId, block: block! };
  }

  it("puts the block back, and moves aside what the calendar placed in its time since", async () => {
    const { todoId, block } = await moved();
    const other = await planned("Filler", { estimateMin: 60 });
    expect(spans(await blocksOf(other))).toEqual(["04 09:00-10:00"]);
    await expectStatus(undo(lastChange(block.id)), 200);
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ id: block.id, start: block.start, end: block.end, pinned: false })]);
    expect(spans(await blocksOf(other))).toEqual(["04 10:00-11:00"]);
  });

  it.each<[string, () => Promise<unknown>, RegExp]>([
    ["a meeting is there", () => busy("09:00", "10:00"), /meeting or busy time/i],
    ["another block that stays put is there", () => pinAt("Call", "09:00", "10:00"), /another block/i],
    ["its owner is off then", () => expectStatus(call("PUT", `/api/calendar/overrides/${MONDAY}`, { kind: "off" }), 200), /taken off/i],
  ])("is refused with the reason, and the block stays where it was moved, when %s", async (_why, happens, reason) => {
    const { todoId, block } = await moved();
    await happens();
    const before = (await readCalendar()).blocks;
    const reply = await undo(lastChange(block.id));
    expect([reply.status, reply.body.code, reply.body.error]).toEqual([409, "calendar_block_no_room", expect.stringMatching(reason)]);
    expect((await readCalendar()).blocks).toEqual(before);
    expect(spans(await blocksOf(todoId))).toEqual(["04 13:00-14:00"]);
    expect((await blocksOf(todoId))[0]!.pinned).toBe(true);
  });

  it("is refused when the time it left has passed", async () => {
    const { block } = await moved();
    vi.setSystemTime(new Date(at(MONDAY, "11:00")));
    await readCalendar();
    const reply = await undo(lastChange(block.id));
    expect([reply.status, reply.body.error]).toEqual([409, expect.stringMatching(/passed/i)]);
  });

  it("still takes back a change that only pinned it", async () => {
    const todoId = await planned("Report", { estimateMin: 60 });
    const [block] = await blocksOf(todoId);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: true }, sized), 200);
    await busy("09:00", "10:00");
    await expectStatus(undo(lastChange(block!.id)), 200);
    expect((await blocksOf(todoId))[0]).toMatchObject({ id: block!.id, pinned: false });
  });
});

describe("a delete taken back after the day was lightened", () => {
  it("goes back, and the block lightening moved goes with the work it stood in for", async () => {
    const id = await busy("08:00", "13:50");
    const todoId = await planned("Report", { estimateMin: 60 }, { priority: 1 });
    await blocksOf(todoId);
    h.db.prepare("DELETE FROM calendar_busy_blocks WHERE id = ?").run(id);
    h.repair.settle("@operator");
    const [block] = await blocksOf(todoId);
    expect(spans([block!])).toEqual(["04 14:00-15:00"]);
    await remove(block!);
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-10:00"]);
    // Work that comes after it in the day, until the day is full and the replacement is what lightening moves.
    const high = await planned("high", { estimateMin: 240 }, { priority: 3 });
    const medium = await planned("medium", { estimateMin: 180 }, { priority: 2 });
    expect([spans(await blocksOf(high)), spans(await blocksOf(medium))]).toEqual([["04 10:00-14:00"], ["04 14:00-17:00"]]);
    const lightened = await expectStatus(call("POST", `/api/calendar/day-load/${MONDAY}/defer`, {}, sized), 200);
    expect(lightened.moved).toEqual([expect.objectContaining({ todoId })]);
    expect(spans(await blocksOf(todoId))).toEqual(["05 09:00-10:00"]);

    await expectStatus(undo(lastChange(block!.id, "after IS NULL")), 200);
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ id: block!.id, start: block!.start, end: block!.end })]);
    expect((await blocksOf(medium)).reduce((sum, one) => sum + (Date.parse(one.end) - Date.parse(one.start)) / 60_000, 0)).toBe(180);
  });
});

describe("the sentence for a block shorter than the Todo's smallest block", () => {
  it("names both sizes when the smallest was raised after the delete", async () => {
    const meetings = [await busy("08:00", "13:50"), await busy("14:40", "15:00"), await busy("15:50", "16:10")];
    const todoId = await planned("Report", { estimateMin: 90, minChunkMin: 30 });
    const blocks = await blocksOf(todoId);
    expect(blocks).toHaveLength(3);
    for (const id of meetings) await expectStatus(call("DELETE", `/api/calendar/busy/${id}`, {}, sized), 200);
    const gone = blocks[1]!;
    const minutes = (Date.parse(gone.end) - Date.parse(gone.start)) / 60_000;
    await remove(gone);
    await schedule(todoId, { minChunkMin: 60 });
    const reply = await undo(lastChange(gone.id, "after IS NULL"));
    expect([reply.status, reply.body.code]).toEqual([409, "calendar_block_no_room"]);
    expect(reply.body.error).toBe(`The Todo's smallest block is now 60 minutes and this one is ${minutes}; a shorter block can only be the last piece of its work`);
  });
});
