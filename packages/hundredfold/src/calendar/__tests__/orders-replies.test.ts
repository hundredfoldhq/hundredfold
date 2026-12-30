/**
 * What the calendar's replies say of the orders (specs/024-calendar-order/contracts/http.md, "Reading"; T029), field by field.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { at, call, expectStatus, MONDAY, planned, readCalendar, settle, startCalendar, stopCalendar } from "./placement-harness.js";
import { clean, order, repeat, scheduleOf, todo, write } from "../orders/__tests__/harness.js";

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let harness: Harness;
let db: DatabaseType;

beforeAll(async () => {
  harness = await startCalendar();
  db = harness.db;
});

afterAll(stopCalendar);
beforeEach(async () => {
  await settle();
  clean(db);
});

const scheduled = (title: string, extra: Record<string, unknown> = {}) => planned(title, { estimateMin: 30 }, { department: "platform", ...extra });
const refTo = (id: string, title: string, status = "backlog") => ({ type: "todo", id, title, status });

type Row = Record<string, any>;
const blockOf = (view: Row, todoId: string): Row => (view.blocks as Row[]).find((block) => block.todoId === todoId)!;
/** The entries of a kind, less the board's name, which every row of a reply may carry. */
const risks = (view: Row, kind: string): Row[] =>
  (view.atRisk as Row[]).filter((item) => item.kind === kind).map(({ board: _board, ...item }) => item);

const read = async () => {
  harness.repair.run("@operator");
  await settle();
  return readCalendar();
};

describe("a block", () => {
  it("names what it comes after, and only where an order set where it is", async () => {
    // Placed one by one, so that the later one stands first and the order is what moves it.
    const ids: string[] = [];
    for (const title of ["Send", "Write", "Other"]) {
      ids.push(await scheduled(title));
      await read();
    }
    const [send, write_, other] = ids as [string, string, string];
    await order(send, write_);
    const view = await read();
    expect(blockOf(view, send).after).toEqual([refTo(write_, "Write")]);
    expect(blockOf(view, write_)).not.toHaveProperty("after");
    expect(blockOf(view, other)).not.toHaveProperty("after");
    expect(blockOf(view, send)).not.toHaveProperty("outOfOrder");
    expect(blockOf(view, send).reason).toContain("after what it comes after");
    expect(blockOf(view, send).reason).not.toContain("Write");
  });

  it("names what it comes after where a run put it, in the run's own words", async () => {
    const [write_, send] = [await scheduled("Write"), await scheduled("Send")];
    await order(send, write_);
    const placed = blockOf(await read(), send);
    const { insertRun } = await import("../runs/store.js");
    const startedAt = new Date().toISOString();
    const run = insertRun(db, { owner: "@operator", trigger: "manual", status: "applied", fingerprint: "none", startedAt });
    // As a run leaves a block it put there: its own words, and the run that wrote them.
    db.prepare("UPDATE calendar_work_blocks SET reason = 'After lunch', run_id = ? WHERE id = ?").run(run, placed.id);
    expect(blockOf(await readCalendar(), send)).toMatchObject({ reason: "After lunch", after: [refTo(write_, "Write")] });
    // A run that started after the earlier one had ended was not held back by it.
    db.prepare("UPDATE calendar_runs SET started_at = ? WHERE id = ?").run(at(MONDAY, "14:00"), run);
    expect(blockOf(await readCalendar(), send)).not.toHaveProperty("after");
  });

  it("is marked out of order with the other, both, and listed once under At risk", async () => {
    const [write_, send] = [await todo("Write"), await todo("Send")];
    for (const [id, time] of [[write_, "14:00"], [send, "10:00"]] as const) {
      await expectStatus(write(id, undefined, { fixedStart: at(MONDAY, time), fixedDurationMin: 30 }), 200);
    }
    await order(send, write_);
    const view = await read();
    expect([blockOf(view, write_).outOfOrder, blockOf(view, send).outOfOrder]).toEqual([true, true]);
    expect(risks(view, "out_of_order")).toEqual([
      { kind: "out_of_order", todoId: send, title: "Send", blockId: blockOf(view, send).id, earlier: refTo(write_, "Write") },
    ]);
  });
});

describe("work with no time", () => {
  it("says what it waits for, on the calendar and in the Todo's Planned line", async () => {
    const write_ = await todo("Write");
    const send = await scheduled("Send");
    await order(send, write_, "must_after");
    const view = await read();
    expect((view.unscheduled as Row[]).find((row) => row.todoId === send)).toMatchObject({ reason: "waiting_for_order", waitsFor: [refTo(write_, "Write")] });
    expect(risks(view, "unplaced")).toEqual([]);
    expect((await scheduleOf(send)).planned).toEqual({ state: "not_scheduled", why: "waiting_for_order", text: `waiting for ${write_} Write` });
  });

  it("names a repeat for a day of it that has no Todo yet", async () => {
    const walk = await repeat("Walk", { stackLimit: 1 });
    const practice = await repeat("Practice", { leadMin: 3 * 24 * 60 });
    await expectStatus(call("PATCH", `/api/calendar/series/${practice.id}`, { orders: [{ do: "set", earlier: walk.id, kind: "must_after" }] }), 200);
    const view = await read();
    const waiting = (view.unscheduled as Row[]).filter((row) => row.title === "Practice" && row.waitsFor);
    const names = waiting.flatMap((row) => row.waitsFor as Row[]).map((ref) => [ref.type, ref.title]);
    expect(names.length).toBeGreaterThan(0);
    expect(names).toEqual(names.map(() => ["series", "Walk"]));
  });
});

describe("a held Todo", () => {
  it("is told under At risk with what it waits for", async () => {
    const write_ = await todo("Write");
    const send = await scheduled("Send");
    await order(send, write_, "must_after");
    await expectStatus(call("POST", `/api/work-items/${write_}/status`, { status: "cancelled" }), 200);
    const view = await read();
    expect(risks(view, "held")).toEqual([{ kind: "held", todoId: send, title: "Send", earlier: refTo(write_, "Write", "cancelled") }]);
    expect(risks(view, "out_of_order")).toEqual([]);
  });
});

describe("a session that may use the calendar", () => {
  it("is told the same of each earlier one as its owner", async () => {
    const write_ = await todo("Write");
    const send = await scheduled("Send");
    await order(send, write_, "must_after");
    const owners = (await read()).unscheduled as Row[];
    const registry = await import("../../sessions/registry.js");
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:order-reader", employee: "route-worker" } as never).id;
    const { asSession } = await import("./runs-harness.js");
    const view = await expectStatus(call("GET", "/api/calendar?from=2027-01-04&to=2027-01-17&owner=@operator", undefined, await asSession(session)), 200);
    const rowOf = (rows: Row[]) => rows.find((row) => row.todoId === send);
    expect(rowOf(view.unscheduled)).toMatchObject({ reason: "waiting_for_order", waitsFor: [refTo(write_, "Write")] });
    expect(rowOf(view.unscheduled)!.waitsFor).toEqual(rowOf(owners)!.waitsFor);
  });
});
