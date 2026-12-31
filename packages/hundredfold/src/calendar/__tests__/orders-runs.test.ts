/**
 * A scheduler run is told of the orders, and nothing it is given names an earlier Todo its calendar's owner may not read
 * (specs/024-calendar-order, T026 and FR-045).
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { at, MONDAY, planned, startCalendar, stopCalendar } from "./placement-harness.js";
import { clean, order, quiet, repeat, repeatOrder } from "../orders/__tests__/harness.js";

let db: DatabaseType;
let context: typeof import("../runs/context.js");
let harness: Awaited<ReturnType<typeof startCalendar>>;

beforeAll(async () => {
  harness = await startCalendar();
  db = harness.db;
  quiet(harness.repair);
  context = await import("../runs/context.js");
});

afterAll(stopCalendar);
beforeEach(() => {
  clean(db);
  for (const table of ["calendar_run_todos", "session_private_marks"]) db.exec(`DELETE FROM ${table}`);
});

const told = () => context.runContext({
  db, owner: "@operator", runId: "run_1", sessionId: "session-1", config: harness.context.getConfig(), now: Date.now(),
});

const todoOf = (title: string, extra: Record<string, unknown> = {}) => planned(title, { estimateMin: 60 }, { department: "platform", ...extra });

describe("what a run is told", () => {
  it("has the orders, and says nothing of them where there are none", async () => {
    const [write, send] = [await todoOf("Write"), await todoOf("Send", { dueAt: at(MONDAY, "17:00") })];
    expect(told().proposal).not.toHaveProperty("orders");
    const rules = told().rules.length;
    await order(send, write, "must_after");
    const run = told();
    expect(run.proposal.orders).toEqual([{ todoId: send, comesAfter: write, must: true }]);
    expect(run.rules).toHaveLength(rules + 1);
    const starts = run.proposal.adds.filter((add) => add.todoId === send).map((add) => add.start);
    const ends = run.proposal.adds.filter((add) => add.todoId === write).map((add) => add.end);
    expect(starts[0]! >= ends.sort().at(-1)!).toBe(true);
  });

  it("names no earlier Todo its owner may not read", async () => {
    const board = await (await import("../../gateway/__tests__/todo-route-harness.js")).call("POST", "/api/boards", { name: "Vault" });
    const secret = await todoOf("Secret", { department: board.body.department });
    const send = await todoOf("Send");
    await order(send, secret, "must_after");
    const { makePrivate } = await import("./private-boards-fixture.js");
    const { createUser } = await import("../../accounts/users.js");
    const ana = createUser(db, { email: "ana@example.test", displayName: "Ana", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id;
    // Another person's board, which the operator is not on.
    makePrivate(db, board.body.department, { personalOwner: `user:${ana}` });
    const run = told();
    expect(JSON.stringify(run)).not.toContain(secret);
    expect(run.proposal.unplaced).toEqual([expect.objectContaining({ todoId: send, why: "waiting_for_order", waitsFor: [] })]);
  });
});

describe("an earlier one on no calendar", () => {
  it("is recorded as told to the run, and its private board is the session's to keep", async () => {
    const board = (await (await import("../../gateway/__tests__/todo-route-harness.js")).call("POST", "/api/boards", { name: "Attic" })).body.department;
    const { todo } = await import("../orders/__tests__/harness.js");
    const [write, send] = [await todo("Write", { department: board, dueAt: at(MONDAY, "12:00") }), await todoOf("Send")];
    await order(send, write);
    const { makePrivate } = await import("./private-boards-fixture.js");
    makePrivate(db, board, { personalOwner: "@operator" });
    expect(told().proposal.orders).toEqual([{ todoId: send, comesAfter: write }]);
    expect(db.prepare("SELECT todo_id FROM calendar_run_todos WHERE run_id = 'run_1'").pluck().all()).toContain(write);
    expect(db.prepare("SELECT department FROM session_private_marks WHERE session_id = 'session-1'").pluck().all()).toContain(board);
  });
});

describe("an earlier one that is a repeat", () => {
  it("is named to no run, whether or not its owner may read it", async () => {
    const board = (await (await import("../../gateway/__tests__/todo-route-harness.js")).call("POST", "/api/boards", { name: "Cellar" })).body.department;
    const warm = await repeat("Warm-up", { board });
    const practice = await repeat("Practice");
    await repeatOrder(practice.id, warm.id, "must_after");
    const named = () => {
      const run = told();
      return JSON.stringify([run.proposal.orders ?? [], run.proposal.unplaced]);
    };
    expect(named()).not.toMatch(/ser_|preview:/);
    const { makePrivate } = await import("./private-boards-fixture.js");
    const { createUser } = await import("../../accounts/users.js");
    const bea = createUser(db, { email: "bea@example.test", displayName: "Bea", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id;
    makePrivate(db, board, { personalOwner: `user:${bea}` });
    expect(named()).not.toMatch(/ser_|preview:/);
    expect(JSON.stringify(told())).not.toContain(warm.id);
  });
});

describe("a run's at-risk list", () => {
  it("keeps an order whose earlier end the reader may read, and names none it may not", async () => {
    const { runAtRisk } = await import("../privacy/calendar-replies.js");
    const items = [{ kind: "out_of_order", todoId: "PLA-1", blockId: null, earlier: "PLA-2" }, { kind: "held", todoId: "PLA-3", earlier: "PLA-4" }];
    expect(runAtRisk(items, (id) => id !== "PLA-4")).toEqual([items[0], { ...items[1], earlier: null }]);
    expect(runAtRisk(items, (id) => id !== "PLA-1")).toEqual([items[1]]);
  });

  it("names no repeat, nor a day of one still to come", async () => {
    const { runAtRisk } = await import("../privacy/calendar-replies.js");
    const items = ["ser_1", "preview:ser_1:2027-01-05"].map((earlier) => ({ kind: "out_of_order", todoId: "PLA-1", blockId: null, earlier }));
    expect(runAtRisk(items, () => true).map((item) => item.earlier)).toEqual([null, null]);
  });
});
