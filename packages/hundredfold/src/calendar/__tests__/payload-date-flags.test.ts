import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { call, config, context, startRouteHarness, stopRouteHarness } from "../../gateway/__tests__/todo-route-harness.js";

/** `dueDateOnly` and `startDateOnly` on the Todo payloads, which are read whether or not the calendar is on. */

let db: import("better-sqlite3").Database;
const events: Array<{ id: string; value?: Record<string, unknown> }> = [];

/** The requests run with the calendar switched this way. */
function useCalendar(enabled: boolean) {
  (context as { getConfig: typeof config }).getConfig = () => ({ ...config(), calendar: { enabled, timeZone: "Europe/London" } });
}

beforeAll(async () => {
  await startRouteHarness();
  db = (await import("../../shared/db.js")).initDb();
  (context as { emit: (event: string, payload: unknown) => void }).emit = (event, payload) => {
    if (event === "company:changed") events.push(payload as (typeof events)[number]);
  };
  (await import("../../work-items/live-events.js")).setTodoLiveEmitter((event) => events.push(event as never));
});
afterAll(async () => {
  (context as { getConfig: typeof config }).getConfig = config;
  (context as { emit: (event: string, payload: unknown) => void }).emit = () => {};
  (await import("../../work-items/live-events.js")).setTodoLiveEmitter(null);
  await stopRouteHarness();
});

const create = async (body: Record<string, unknown>) => {
  const reply = await call("POST", "/api/work-items", body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.workItem;
};
const flagsOf = (row: { dueDateOnly?: boolean; startDateOnly?: boolean }) => [row.dueDateOnly, row.startDateOnly];
const listed = async () => (await call("GET", "/api/work-items?limit=200")).body.workItems as Array<Record<string, any>>;

/** How many times `run` reads the flag table. */
async function flagQueries(run: () => Promise<unknown>): Promise<number> {
  const prepare = vi.spyOn(db, "prepare");
  try {
    await run();
    return prepare.mock.calls.filter(([sql]) => String(sql).includes("todo_time_precision")).length;
  } finally {
    prepare.mockRestore();
  }
}

describe.each([["off", false], ["on", true]])("date-only flags with the calendar %s", (_state, enabled) => {
  let whole: Record<string, any>;
  let timed: Record<string, any>;
  let child: Record<string, any>;

  beforeAll(async () => {
    useCalendar(enabled);
    whole = await create({ title: "whole days", dueAt: "2026-03-05", startAt: "2026-03-01" });
    timed = await create({ title: "timed", dueAt: "2026-03-05T17:00:00.000Z", startAt: "2026-03-01T09:00:00.000Z" });
    child = await create({ title: "child", parentId: whole.id, dueAt: "2026-03-04" });
  });

  it("are on the create reply, false for a date the Todo does not have", () => {
    expect([flagsOf(whole), flagsOf(timed), flagsOf(child)]).toEqual([[true, true], [false, false], [true, false]]);
  });

  it("are on every read of the Todo", async () => {
    const rows = await listed();
    const byId = (id: string) => flagsOf(rows.find((row) => row.id === id)!);
    expect([byId(whole.id), byId(timed.id), byId(child.id)]).toEqual([[true, true], [false, false], [true, false]]);
    for (const [todo, flags] of [[whole, [true, true]], [timed, [false, false]]] as const) {
      expect(flagsOf((await call("GET", `/api/work-items/${todo.id}`)).body.workItem)).toEqual(flags);
      expect(flagsOf((await call("GET", `/api/work-items?ids=${todo.id}`)).body.workItems[0].workItem)).toEqual(flags);
    }
    const tree = (await call("GET", `/api/work-items/${whole.id}/tree`)).body.tree.root;
    expect([flagsOf(tree), flagsOf(tree.children[0])]).toEqual([[true, true], [true, false]]);
    const trees = (await call("GET", `/api/work-items/trees?ids=${whole.id},${timed.id}`)).body.trees;
    expect([flagsOf(trees[whole.id].root.children[0]), flagsOf(trees[timed.id].root)]).toEqual([[true, false], [false, false]]);
  });

  it("go with the Todo a write answers and announces", async () => {
    events.length = 0;
    const version = (await call("GET", `/api/work-items/${timed.id}`)).body.workItem.version;
    const reply = await call("PATCH", `/api/work-items/${timed.id}`, { expectedVersion: version, dueAt: "2026-03-06" });
    expect(flagsOf(reply.body.workItem)).toEqual([true, false]);
    const announced = events.filter((event) => event.id === timed.id && event.value);
    expect(announced.map((event) => flagsOf(event.value!))).toEqual(announced.map(() => [true, false]));
    expect(announced.length).toBeGreaterThan(0);
    await call("PATCH", `/api/work-items/${timed.id}`, { expectedVersion: version + 1, dueAt: timed.dueAt });
  });

  it("cost a list, an ids read or a set of trees one query, however many Todos", async () => {
    expect((await listed()).length).toBeGreaterThan(2);
    expect(await flagQueries(listed)).toBe(1);
    expect(await flagQueries(() => call("GET", `/api/work-items?ids=${whole.id},${timed.id},${child.id}`))).toBe(1);
    expect(await flagQueries(() => call("GET", `/api/work-items/trees?ids=${whole.id},${timed.id}`))).toBe(1);
  });
});
