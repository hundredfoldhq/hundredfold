import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, settle, spans, startCalendar, stopCalendar } from "./placement-harness.js";

/** Closing a Todo gives up the time of its coming blocks, which stay where they are. Undoing the close has them hold it again. */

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
  const before = await plan(id);
  await move(id, { status: "done" });
  // The repair that gives up their time runs a moment after the close.
  vi.setSystemTime(Date.now() + 1_000);
  await settle();
  expect(await plan(id)).toEqual(before);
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
  const before = await plan(...family);
  await move(family[0]!, { status: "done", cascade: true });
  await later();
  expect(await plan(...family)).toEqual(before);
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

  it("are still where they were when their time has passed", async () => {
    const todo = await createTodo({ title: "Undone late" });
    await place(todo, "14:00", "15:00");
    await close(todo);
    vi.setSystemTime(new Date(at(MONDAY, "16:00")));
    await undo(todo);
    expect(await plan(todo)).toEqual([["04 14:00-15:00"]]);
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

/** A meeting read from Google, last changed there at `updated`: a sync writes it with no change of its own on the calendar's log. */
const synced = (from: string, to: string, updated: number) =>
  h.db.prepare(`INSERT INTO calendar_external_events (owner, calendar_id, event_id, title, "start", "end", all_day, busy, organizer_self,
      attendee_count, editable, etag, updated) VALUES ('@operator', 'cal', 'g1', 'Meeting', ?, ?, 0, 1, 0, 0, 0, '', ?)`)
    .run(at(MONDAY, from), at(MONDAY, to), new Date(updated).toISOString());
const dayOff = () => expectStatus(call("PUT", `/api/calendar/overrides/${MONDAY}`, { kind: "off" }), 200);
const handPlaced = async (title: string, from: string, to: string) => {
  const id = await createTodo({ title });
  await place(id, from, to);
  return id;
};
/** Two planned Todos, with the first one's block under way. */
const underWay = async () => {
  const ids = [await planned("First", { estimateMin: 60 }), await planned("Second", { estimateMin: 60 })];
  vi.setSystemTime(new Date(at(MONDAY, "09:18")));
  return ids;
};

/** Each lays something over a block, and answers the Todos whose blocks to look at, the one to close first. */
const OVERLAPS: Array<[string, () => Promise<string[]>]> = [
  ["another block placed by hand", async () => [await handPlaced("A", "14:00", "15:00"), await handPlaced("B", "14:30", "15:30")]],
  ["busy time", async () => {
    const ids = [await handPlaced("A", "14:00", "15:00")];
    await busy("14:30", "15:00");
    return ids;
  }],
  ["a meeting read from Google", async () => {
    const ids = [await handPlaced("A", "14:00", "15:00")];
    synced("14:30", "15:00", Date.now() - 60_000);
    return ids;
  }],
  ["a day off", async () => {
    await dayOff();
    return [await handPlaced("A", "14:00", "15:00")];
  }],
  ["busy time its planned block was moved onto", async () => {
    await busy("14:30", "15:00");
    const id = await planned("A", { estimateMin: 60 });
    await moveBlockOf(id, "14:00", "15:00");
    return [id];
  }],
  ["busy time, while it is under way", async () => {
    const ids = await underWay();
    await busy("09:40", "10:00");
    return ids;
  }],
  ["another block, while it is under way", async () => {
    const ids = await underWay();
    return [...ids, await handPlaced("Hand", "09:30", "10:00")];
  }],
];

describe.each([["undone", { undoClose: true }], ["opened again", {}]] as const)("a close that was %s", (_how, how) => {
  beforeEach(() => void h.db.exec("DELETE FROM calendar_external_events"));
  const reopen = async (id: string) => {
    await move(id, { status: "backlog", ...how });
    await settle();
    await repairAgain();
  };

  it.each(OVERLAPS)("puts back a block that already overlapped %s", async (_what, lay) => {
    const ids = await lay();
    await later();
    const before = await plan(...ids);
    await move(ids[0]!, { status: "done" });
    await later();
    // One under way ends with its Todo; one to come stays where it is.
    expect(await plan(ids[0]!)).toEqual([before[0]![0] === "04 09:00-10:00" ? ["04 09:00-09:20"] : before[0]]);
    await reopen(ids[0]!);
    expect(await plan(...ids)).toEqual(before);
  });

  it.each([
    ["a meeting read from Google", () => synced("14:30", "15:00", Date.now())],
    ["a day off", dayOff],
  ] as Array<[string, () => unknown]>)("leaves a block away when %s has come since", async (_what, arrive) => {
    const todo = await handPlaced("A", "14:00", "15:00");
    await close(todo);
    await arrive();
    await later();
    await reopen(todo);
    expect(await blocksOf(todo)).toEqual([]);
  });

  it("puts back a block when what it already overlapped was only renamed since", async () => {
    const todo = await handPlaced("A", "14:00", "15:00");
    const visit = await busy("14:30", "15:00");
    await close(todo);
    await expectStatus(call("PATCH", `/api/calendar/busy/${visit}`, { title: "Renamed" }), 200);
    await later();
    await reopen(todo);
    expect(await plan(todo)).toEqual([["04 14:00-15:00"]]);
  });
});

describe("an undone close whose plan can't go back whole", () => {
  /** A hand-placed block under way or to come, closed, and the work after it then moved by hand. */
  async function movedOn(from: string, to: string, lay?: () => Promise<unknown>) {
    const todo = await handPlaced("A", from, to);
    await lay?.();
    const next = await planned("Next", { estimateMin: 60 });
    vi.setSystemTime(new Date(at(MONDAY, "09:18")));
    await move(todo, { status: "done" });
    await later();
    await moveBlockOf(next, "16:00", "17:00");
    return { todo, next };
  }

  it("gives a block it ended early its end back", async () => {
    const { todo, next } = await movedOn("09:00", "10:00");
    expect(await plan(todo)).toEqual([["04 09:00-09:20"]]);
    await undo(todo);
    await repairAgain();
    expect(await plan(todo, next)).toEqual([["04 09:00-10:00"], ["04 16:00-17:00"]]);
  });

  it("leaves a block ended early when the rest of its time was taken since", async () => {
    const { todo } = await movedOn("09:00", "10:00");
    const other = await handPlaced("Took the rest", "09:30", "10:00");
    await undo(todo);
    await repairAgain();
    expect(await plan(todo, other)).toEqual([["04 09:00-09:20"], ["04 09:30-10:00"]]);
  });

  it("puts back a block that already overlapped another and busy time", async () => {
    // The next Todo's work slides into the time as the close frees it, and is then moved away.
    let other = "";
    const { todo } = await movedOn("10:00", "11:00", async () => {
      other = await handPlaced("B", "10:30", "11:30");
      await busy("10:00", "10:30");
    });
    expect(await plan(todo)).toEqual([["04 10:00-11:00"]]);
    await undo(todo);
    await repairAgain();
    expect(await plan(todo, other)).toEqual([["04 10:00-11:00"], ["04 10:30-11:30"]]);
  });
});
