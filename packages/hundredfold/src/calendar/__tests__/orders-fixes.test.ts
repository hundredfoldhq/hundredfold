/**
 * The quick fix for a deadline an order makes late (specs/024-calendar-order, T030 and FR-044): every order between the two is
 * set aside together.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { at, blocksOf, call, expectStatus, MONDAY, planned, sent, settle, startCalendar, stopCalendar } from "./placement-harness.js";
import { clean, link, order, scheduleOf, todo, write } from "../orders/__tests__/harness.js";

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
  sent.length = 0;
});

/** `send` is due today and waits for a `write` that is due only tomorrow and has nobody's time, so it gets none before then. */
async function late() {
  const write_ = await todo("Write", { dueAt: at("2027-01-05", "12:00") });
  const send = await planned("Send", { estimateMin: 30 }, { department: "platform", dueAt: at(MONDAY, "17:00") });
  await order(send, write_, "must_after");
  await link(write_, send);
  harness.repair.run("@operator");
  await settle();
  return { write_, send };
}

const fixesOf = async (id: string) =>
  (await expectStatus(call("GET", `/api/work-items/${id}/deadline-fixes`), 200)).fixes as Array<{ kind: string; orderIds?: string[]; state: string }>;

describe("a deadline an order makes late", () => {
  it("says so, and offers to set every order between the two aside", async () => {
    const { write_, send } = await late();
    const { riskReason } = await scheduleOf(send);
    expect(riskReason).toContain("it comes after another Todo");
    const [fix] = (await fixesOf(send)).filter((one) => one.kind === "set_aside_order");
    const [setting] = (await scheduleOf(send)).orders.after.filter((entry: { kind: string }) => entry.kind === "must_after");
    // Due the same day, it is inside its warning margin however it is placed: at risk and no longer missed.
    expect(fix).toMatchObject({ state: "at_risk" });
    expect([...fix!.orderIds!].sort()).toEqual([`link:${write_}`, setting.id].sort());
    expect(sent.join("\n")).toContain("set aside the order that keeps it waiting");
  });

  it("is put right by the fix, both set aside and the link kept", async () => {
    const { send } = await late();
    expect((await scheduleOf(send)).deadlineState).toBe("will_miss");
    const [fix] = (await fixesOf(send)).filter((one) => one.kind === "set_aside_order");
    await expectStatus(call("POST", `/api/work-items/${send}/deadline-fixes`, { kind: "set_aside_order", orderIds: fix!.orderIds }), 200);
    const { orders, deadlineState } = await scheduleOf(send);
    expect(orders.after.map((entry: { state: string }) => entry.state)).toEqual(["set_aside", "set_aside"]);
    expect(deadlineState).toBe("at_risk");
    expect(await blocksOf(send)).toHaveLength(1);
    expect(db.prepare("SELECT COUNT(*) FROM work_item_relations").pluck().get()).toBe(1);
  });

  it("offers the orders of two earlier ones together where neither alone frees it, and none that changes nothing", async () => {
    const due = { dueAt: at("2027-01-05", "12:00") };
    const [write_, draft] = [await todo("Write", due), await todo("Draft", due)];
    const read = await planned("Read", { estimateMin: 30 }, { department: "platform", priority: 3 });
    const send = await planned("Send", { estimateMin: 30 }, { department: "platform", dueAt: at(MONDAY, "17:00") });
    for (const earlier of [write_, draft]) await order(send, earlier, "must_after");
    await order(send, read);
    harness.repair.run("@operator");
    await settle();
    const offered = (await fixesOf(send)).filter((one) => one.kind === "set_aside_order");
    const byEarlier = new Map((await scheduleOf(send)).orders.after.map((entry: { id: string; earlier: { id: string } }) => [entry.earlier.id, entry.id]));
    expect(offered.map((one) => [...one.orderIds!].sort())).toEqual([[byEarlier.get(write_), byEarlier.get(draft)].sort()]);
    await expectStatus(call("POST", `/api/work-items/${send}/deadline-fixes`, { kind: "set_aside_order", orderIds: offered[0]!.orderIds }), 200);
    const states = (await scheduleOf(send)).orders.after.map((entry: { earlier: { id: string }; state: string }) => [entry.earlier.id, entry.state]);
    expect(Object.fromEntries(states)).toEqual({ [write_]: "set_aside", [draft]: "set_aside", [read]: "counts" });
    expect((await scheduleOf(send)).deadlineState).not.toBe("will_miss");
  });

  it("refuses part of what is between two Todos", async () => {
    const { write_, send } = await late();
    const reply = await call("POST", `/api/work-items/${send}/deadline-fixes`, { kind: "set_aside_order", orderIds: [`link:${write_}`] });
    expect([reply.status, reply.body.code]).toEqual([409, "calendar_fix_not_offered"]);
  });

  it("refuses orders it does not offer", async () => {
    const { send } = await late();
    const reply = await call("POST", `/api/work-items/${send}/deadline-fixes`, { kind: "set_aside_order", orderIds: ["ord_other"] });
    expect([reply.status, reply.body.code]).toEqual([409, "calendar_fix_not_offered"]);
    expect((await scheduleOf(send)).orders.after.map((entry: { state: string }) => entry.state)).toEqual(["counts", "counts"]);
  });

  it("has no such fix where no order holds the Todo back", async () => {
    const send = await planned("Send", { estimateMin: 6000 }, { department: "platform", dueAt: at(MONDAY, "17:00") });
    harness.repair.run("@operator");
    await expectStatus(write(send, undefined, { estimateMin: 6000 }), 200);
    expect((await fixesOf(send)).filter((one) => one.kind === "set_aside_order")).toEqual([]);
  });
});
