/**
 * The other writers of blocks keep the orders (specs/024-calendar-order, T027): lightening a day, planning again from now,
 * and undoing a run, a change and a close. The repair that follows leaves every order kept, and does not undo an undo that
 * broke none.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, blocksOf, call, expectStatus, MONDAY, planned, settle, spans } from "./placement-harness.js";
import { emptyRuns, fireRun, sized, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { clean, close, order, tick } from "../orders/__tests__/harness.js";

let h: RunsHarness;

beforeAll(async () => {
  h = await startRuns();
});
afterAll(() => stopRuns(h));
beforeEach(async () => {
  await settle();
  clean(h.db);
  emptyRuns(h);
});

const repair = () => h.repair.run("@operator");
const todoOf = (title: string, estimateMin = 60, extra: Record<string, unknown> = {}) =>
  planned(title, { estimateMin }, { department: "platform", ...extra });

/** `send` comes after `write`, both placed. */
async function pair(estimateMin = 60): Promise<{ write: string; send: string }> {
  const [write, send] = [await todoOf("Write", estimateMin, { priority: 1 }), await todoOf("Send", estimateMin, { priority: 3 })];
  await order(send, write, "must_after");
  repair();
  await settle();
  return { write, send };
}

/** No block of the later one starts before the earlier one ends, and both have some. */
async function expectKept({ write, send }: { write: string; send: string }) {
  const [before, after] = [await blocksOf(write), await blocksOf(send)];
  expect([before.length > 0, after.length > 0]).toEqual([true, true]);
  const end = before.map((block) => block.end).sort().at(-1)!;
  expect(after.map((block) => block.start).sort()[0]! >= end).toBe(true);
}

const times = async ({ write, send }: { write: string; send: string }) => [spans(await blocksOf(write)), spans(await blocksOf(send))];

/** A repair after the one that settled the last change moves nothing: the plan stands. */
async function expectSettled(both: { write: string; send: string }) {
  await settle();
  const before = await times(both);
  repair();
  await settle();
  expect(await times(both)).toEqual(before);
  await expectKept(both);
}

/** The newest change a person made to the Todo's block. */
const lastMove = async (todoId: string): Promise<string> => {
  const [block] = await blocksOf(todoId);
  return h.db.prepare("SELECT id FROM calendar_changes WHERE entity = 'block' AND entity_id = ? AND source <> 'placer' ORDER BY rowid DESC LIMIT 1")
    .pluck().get(block!.id) as string;
};

describe("a later one dragged in front of its earlier one (FR-012, FR-043, T031)", () => {
  /** Write at 14:00, where it prefers, and Send after it. */
  async function afternoon() {
    const write = await planned("Write", { estimateMin: 30, preferredTime: "14:00" }, { department: "platform" });
    const send = await todoOf("Send", 30);
    await order(send, write, "must_after");
    repair();
    await settle();
    return { write, send };
  }

  const drag = async (todoId: string, from: string, to: string) => {
    const [block] = await blocksOf(todoId);
    tick();
    return expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { start: at(MONDAY, from), end: at(MONDAY, to) }), 200);
  };

  const marked = async (todoId: string) => (await blocksOf(todoId)).map((block) => (block as { outOfOrder?: true }).outOfOrder ?? false);

  it("has the earlier one moved in front where there is room, and Undo puts both back", async () => {
    const both = await afternoon();
    const before = await times(both);
    const reply = await drag(both.send, "10:00", "10:30");
    expect(reply.changeId).toEqual(expect.any(String));
    repair();
    await expectKept(both);
    expect([await marked(both.write), await marked(both.send)]).toEqual([[false], [false]]);
    expect((await times(both))[0]).not.toEqual(before[0]);
    tick();
    await expectStatus(call("POST", `/api/calendar/changes/${reply.changeId}/undo`, {}), 200);
    await settle();
    expect(await times(both)).toEqual(before);
  });

  it("stays where it was put where there is no room, and both are marked", async () => {
    const both = await afternoon();
    const before = await times(both);
    await drag(both.send, "08:15", "08:45");
    repair();
    await settle();
    expect((await times(both))[0]).toEqual(before[0]);
    expect([await marked(both.write), await marked(both.send)]).toEqual([[true], [true]]);
  });
});

describe("a writer of blocks", () => {
  it("lightening a day keeps the order", async () => {
    const both = await pair(240);
    tick();
    await expectStatus(call("POST", `/api/calendar/day-load/${MONDAY}/defer`, {}), 200);
    await expectSettled(both);
  });

  it("planning again from now keeps the order", async () => {
    const both = await pair();
    vi.setSystemTime(new Date(at(MONDAY, "09:30")));
    await expectStatus(call("POST", "/api/calendar/replan-from-now", {}), 200);
    await expectSettled(both);
  });

  it("undoing a change puts the block back, and the later one with it", async () => {
    const both = await pair();
    const before = await times(both);
    const [block] = await blocksOf(both.write);
    tick();
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00") }), 200);
    repair();
    await expectKept(both);
    tick();
    await expectStatus(call("POST", `/api/calendar/changes/${await lastMove(both.write)}/undo`, {}), 200);
    await expectSettled(both);
    expect((await times(both))[0]).toEqual(before[0]);
  });

  it("undoing a close puts back both, as they were", async () => {
    const both = await pair();
    const before = await times(both);
    await close(both.write, "done");
    await settle();
    repair();
    tick();
    await expectStatus(call("POST", `/api/work-items/${both.write}/status`, { status: "backlog" }), 200);
    await settle();
    await expectSettled(both);
    expect(await times(both)).toEqual(before);
  });

  it("a run's change and its undo both stand", async () => {
    const both = await pair();
    const before = await times(both);
    const [first] = await blocksOf(both.write);
    const [second] = await blocksOf(both.send);
    // Before the blocks come within the freeze window.
    vi.setSystemTime(new Date(at(MONDAY, "07:00")));
    const run = await fireRun(h);
    const move = (todoId: string, blockId: string, from: string, to: string) =>
      ({ op: "move", todoId, blockId, start: at(MONDAY, from), end: at(MONDAY, to), why: "w" });
    const reply = await submitAs(run.sessionId, { summary: "Moved both", changes: [move(both.write, first!.id, "14:00", "15:00"), move(both.send, second!.id, "15:30", "16:30")] });
    expect(reply.rejected).toEqual([]);
    await expectSettled(both);
    tick();
    await expectStatus(call("POST", `/api/calendar/runs/${run.runId}/undo`, {}, sized), 200);
    await expectSettled(both);
    expect(await times(both)).toEqual(before);
  });
});
