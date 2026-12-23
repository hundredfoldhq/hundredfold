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
const busy = async (from: string, to: string): Promise<string> =>
  (await expectStatus(call("POST", "/api/calendar/busy", { kind: "event", title: "Visit", start: at(MONDAY, from), end: at(MONDAY, to) }), 201)).busy.id;
/** Let a moment pass, and the repair's own wait with it. */
const later = async (ms = 1_000) => {
  vi.setSystemTime(Date.now() + ms);
  await settle();
};
/** A repair of the ordinary kind, which moves work into freed time. */
const repairAgain = async () => {
  await later(60_000);
  h.repair.run("@operator");
};
const plan = async (...ids: string[]) => Promise.all(ids.map(async (id) => spans(await blocksOf(id))));
const idsOf = async (ids: string[]) => Promise.all(ids.map(async (id) => (await blocksOf(id)).map((block) => block.id)));
const moveBlockOf = async (todoId: string, from: string, to: string) => {
  const [block] = await blocksOf(todoId);
  await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { start: at(MONDAY, from), end: at(MONDAY, to) }), 200);
  await later();
};

/** A hand-placed block's Todo closed, and another placed by hand across the time it left. */
async function takenAfterClose() {
  const todo = await createTodo({ title: "Placed by hand" });
  await place(todo, "14:00", "15:00");
  await close(todo);
  const other = await createTodo({ title: "Took its time" });
  await place(other, "14:30", "15:30");
  return { todo, other };
}

/** A parent and two sub-Todos, then a Todo of its own, each planned an hour. */
async function familyAndAfter() {
  const parent = await planned("Parent", { estimateMin: 60 });
  const family = [parent];
  for (const title of ["Sub-Todo one", "Sub-Todo two"]) {
    family.push(await planned(title, { estimateMin: 60 }, { parentId: parent }));
  }
  return { family, after: await planned("After", { estimateMin: 60 }) };
}

const closeFamily = async (family: string[]) => {
  await move(family[0]!, { status: "done", cascade: true });
  await later();
  expect(await plan(...family)).toEqual(family.map(() => []));
};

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
    const { todo, other } = await takenAfterClose();
    await undo(todo);
    expect(await blocksOf(todo)).toEqual([]);
    expect(spans(await blocksOf(other))).toEqual(["04 14:30-15:30"]);
  });

  it("stay away when their time was taken and the Todo is opened again instead", async () => {
    const { todo, other } = await takenAfterClose();
    await move(todo, { status: "backlog" });
    await later();
    expect(await blocksOf(todo)).toEqual([]);
    expect(spans(await blocksOf(other))).toEqual(["04 14:30-15:30"]);
  });

  it("go back when the Todo is opened again instead, as the calendar puts its plan back", async () => {
    const todo = await createTodo({ title: "Opened again" });
    await place(todo, "10:00", "11:00");
    await close(todo);
    await move(todo, { status: "backlog" });
    await settle();
    expect(spans(await blocksOf(todo))).toEqual(["04 10:00-11:00"]);
  });

  it("stay away when their time has passed", async () => {
    const todo = await createTodo({ title: "Undone late" });
    await place(todo, "14:00", "15:00");
    await close(todo);
    vi.setSystemTime(new Date(at(MONDAY, "16:00")));
    await undo(todo);
    expect(await blocksOf(todo)).toEqual([]);
  });

  it("stay away when busy time was added over them meanwhile", async () => {
    const todo = await createTodo({ title: "Placed by hand" });
    await place(todo, "14:00", "15:00");
    await close(todo);
    await busy("14:30", "15:00");
    await undo(todo);
    await later();
    expect(await blocksOf(todo)).toEqual([]);
  });

  it("are back where they were when the calendar has since planned other work there, which moves", async () => {
    const first = await planned("First", { estimateMin: 60 });
    const [was] = await blocksOf(first);
    await close(first);
    const next = await planned("Planned since", { estimateMin: 60 });
    expect(spans(await blocksOf(next))).toEqual(["04 09:00-10:00"]);
    await undo(first);
    await repairAgain();
    expect((await blocksOf(first)).map(({ id }) => id)).toEqual([was!.id]);
    expect(await plan(first, next)).toEqual([["04 09:00-10:00"], ["04 10:00-11:00"]]);
  });

  it("are back where they were when longer work planned since runs into them, and nothing else moves up", async () => {
    const early = await busy("09:00", "10:00");
    const first = await planned("First", { estimateMin: 60 });
    expect(await plan(first)).toEqual([["04 10:10-11:10"]]);
    await close(first);
    await expectStatus(call("DELETE", `/api/calendar/busy/${early}`, {}), 200);
    await later();
    const long = await planned("Long", { estimateMin: 180, noChunks: true });
    const other = await planned("Other", { estimateMin: 60 });
    expect(await plan(long, other)).toEqual([["04 09:00-12:00"], ["04 12:00-13:00"]]);
    await undo(first);
    await repairAgain();
    expect(await plan(first, long, other)).toEqual([["04 10:10-11:10"], ["04 13:00-16:00"], ["04 12:00-13:00"]]);
  });
});

describe("the plan after a close that was undone", () => {
  it("has the Todo's block and the work that moved up back where they were, and keeps them there", async () => {
    const ids = [await planned("First", { estimateMin: 60 }), await planned("Second", { estimateMin: 60 }), await planned("Third", { estimateMin: 60 })];
    const was = await idsOf(ids);
    const before = [["04 09:00-10:00"], ["04 10:00-11:00"], ["04 11:00-12:00"]];
    expect(await plan(...ids)).toEqual(before);
    await close(ids[0]!);
    expect(await plan(...ids.slice(1))).toEqual([["04 09:00-10:00"], ["04 10:00-11:00"]]);
    await undo(ids[0]!);
    expect(await plan(...ids)).toEqual(before);
    await repairAgain();
    expect(await plan(...ids)).toEqual(before);
    expect(await idsOf(ids)).toEqual(was);
  });

  it("has the Todo's block back, with the work that took its time moved out of it, when the plan can't go back whole", async () => {
    const ids = [await planned("First", { estimateMin: 60 }), await planned("Second", { estimateMin: 60 }), await planned("Third", { estimateMin: 60 })];
    const was = await idsOf(ids.slice(0, 1));
    await close(ids[0]!);
    await moveBlockOf(ids[2]!, "15:00", "16:00");
    await undo(ids[0]!);
    await repairAgain();
    expect(await plan(...ids)).toEqual([["04 09:00-10:00"], ["04 10:00-11:00"], ["04 15:00-16:00"]]);
    expect(await idsOf(ids.slice(0, 1))).toEqual(was);
  });

  it("has every block of a parent and its sub-Todos back once", async () => {
    const { family, after } = await familyAndAfter();
    const was = await idsOf(family);
    await closeFamily(family);
    await undo(family[0]!);
    await repairAgain();
    expect(await plan(...family, after)).toEqual([["04 09:00-10:00"], ["04 10:00-11:00"], ["04 11:00-12:00"], ["04 12:00-13:00"]]);
    expect(await idsOf(family)).toEqual(was);
  });

  it("has them back where they were when the plan can't go back whole and earlier time has opened since", async () => {
    const early = await busy("09:00", "10:00");
    const { family, after } = await familyAndAfter();
    const was = await idsOf(family);
    const before = await plan(...family);
    expect(before).toEqual([["04 10:10-11:10"], ["04 11:10-12:10"], ["04 12:10-13:10"]]);
    await closeFamily(family);
    await expectStatus(call("DELETE", `/api/calendar/busy/${early}`, {}), 200);
    await later(10_000);
    await moveBlockOf(after, "15:00", "16:00");
    await undo(family[0]!);
    await repairAgain();
    expect(await plan(...family)).toEqual(before);
    expect(await idsOf(family)).toEqual(was);
  });
});
