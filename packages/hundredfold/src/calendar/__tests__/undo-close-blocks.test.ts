import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, settle, spans, startCalendar, stopCalendar } from "./placement-harness.js";

/** Closing a Todo takes its coming blocks off the calendar a moment later. Undoing the close puts them back. */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let h: Harness;

beforeAll(async () => {
  h = await startCalendar();
}, 60_000);
afterAll(stopCalendar);
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
});

const move = (id: string, body: Record<string, unknown>) => expectStatus(call("PUT", `/api/work-items/${id}/status`, body), 200);
const close = async (id: string) => {
  await move(id, { status: "done" });
  // The repair that takes the blocks runs a moment after the close.
  vi.setSystemTime(Date.now() + 1_000);
  await settle();
  expect(await blocksOf(id)).toEqual([]);
};
const undo = async (id: string) => {
  await move(id, { status: "backlog", undoClose: true });
  await settle();
};
const place = (todoId: string, from: string, to: string) =>
  expectStatus(call("POST", "/api/calendar/blocks", { todoId, start: at(MONDAY, from), end: at(MONDAY, to) }), 201);

describe("the blocks of a Todo whose close was undone", () => {
  it("are back where they were, one a person placed on a Todo nothing plans included", async () => {
    const byHand = await createTodo({ title: "Placed by hand" });
    await place(byHand, "14:00", "15:00");
    const byPlacer = await planned("Planned for me", { estimateMin: 60 });
    const before = [await blocksOf(byHand), await blocksOf(byPlacer)];
    expect(before.map((blocks) => blocks.length)).toEqual([1, 1]);
    for (const [index, id] of [byHand, byPlacer].entries()) {
      await close(id);
      await undo(id);
      const where = ({ id: block, start, end, pinned }: (typeof before)[number][number]) => ({ block, start, end, pinned });
      expect((await blocksOf(id)).map(where)).toEqual(before[index]!.map(where));
    }
  });

  it("stay away when their time was taken meanwhile", async () => {
    const todo = await createTodo({ title: "Placed by hand" });
    await place(todo, "14:00", "15:00");
    await close(todo);
    const other = await createTodo({ title: "Took its time" });
    await place(other, "14:30", "15:30");
    await undo(todo);
    expect(await blocksOf(todo)).toEqual([]);
    expect(spans(await blocksOf(other))).toEqual(["04 14:30-15:30"]);
  });

  it("stay away when the Todo is opened again instead, and when their time has passed", async () => {
    const reopened = await createTodo({ title: "Opened again" });
    const late = await createTodo({ title: "Undone late" });
    await place(reopened, "10:00", "11:00");
    await place(late, "14:00", "15:00");
    await close(reopened);
    await close(late);
    await move(reopened, { status: "backlog" });
    vi.setSystemTime(new Date(at(MONDAY, "16:00")));
    await undo(late);
    expect([await blocksOf(reopened), await blocksOf(late)]).toEqual([[], []]);
  });
});
