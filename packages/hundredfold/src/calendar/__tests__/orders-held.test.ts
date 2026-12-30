/**
 * A Todo whose earlier one was cancelled is held until a person chooses (specs/024-calendar-order, T028; research R8, FR-033,
 * FR-034 and FR-038): under At risk and on the operator's desk.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { at, call, expectStatus, MONDAY, planned, readCalendar, settle, startCalendar, stopCalendar } from "./placement-harness.js";
import { clean, close, link, order, repeat, repeatOrder, scheduleOf, todo, unlink, write } from "../orders/__tests__/harness.js";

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

/** Held rows under At risk, as `todo waits-for`. */
const atRisk = async (): Promise<string[]> =>
  ((await readCalendar()).atRisk as Array<{ kind: string; todoId: string; earlier: unknown }>)
    .filter((item) => item.kind === "held")
    .map((item) => `${item.todoId} ${typeof item.earlier === "string" ? item.earlier : (item.earlier as { id: string }).id}`);

const onDesk = async (): Promise<Array<[string, string]>> => {
  const reply = await expectStatus(call("GET", "/api/work-items?needsAttentionFor=me"), 200);
  return (reply.workItems as Array<{ id: string; attentionLane: string }>).map((item) => [item.id, item.attentionLane]);
};

const scheduled = (title: string, extra: Record<string, unknown> = {}) => planned(title, { estimateMin: 30, ...extra }, { department: "platform" });

/** `send` comes after `write` by one of the three ways, and `write` is cancelled. */
async function held(kind: "must_after" | "link" = "must_after") {
  const [before, later] = [await todo("Write"), await scheduled("Send")];
  if (kind === "link") await link(before, later);
  else await order(later, before, "must_after");
  await close(before, "cancelled");
  return { before, later };
}

describe("a held Todo", () => {
  it.each(["must_after", "link"] as const)("is under At risk and on the desk, held by %s", async (kind) => {
    const { before, later } = await held(kind);
    expect(await atRisk()).toEqual([`${later} ${before}`]);
    expect(await onDesk()).toContainEqual([later, "held"]);
  });

  it("is neither where the order only comes after, or before the earlier one is cancelled", async () => {
    const [before, later] = [await todo("Write"), await scheduled("Send")];
    await order(later, before, "after");
    await close(before, "cancelled");
    const [waited, waiting] = [await todo("Draft"), await scheduled("Post")];
    await order(waiting, waited, "must_after");
    expect(await atRisk()).toEqual([]);
    expect((await onDesk()).map(([id]) => id)).not.toContain(waiting);
  });

  it.each<[string, (ids: { before: string; later: string }) => Promise<unknown>]>([
    ["the earlier one is opened again", ({ before }) => expectStatus(call("POST", `/api/work-items/${before}/status`, { status: "backlog" }), 200)],
    ["the order is set aside", async ({ before, later }) => {
      const [set] = (await scheduleOf(later)).orders.after;
      expect(set.earlier.id).toBe(before);
      await expectStatus(write(later, [{ do: "set_aside", order: set.id }]), 200);
    }],
    ["another is waited for", async ({ later }) => {
      const [set] = (await scheduleOf(later)).orders.after;
      await expectStatus(write(later, [{ do: "replace", order: set.id, earlier: await todo("Other") }]), 200);
    }],
    ["it is cancelled too", ({ later }) => close(later, "cancelled")],
    ["it is marked done", ({ later }) => close(later, "done")],
  ])("is no longer held once %s", async (_, end) => {
    const ids = await held();
    await end(ids);
    expect(await atRisk()).toEqual([]);
    expect((await onDesk()).filter(([, lane]) => lane === "held")).toEqual([]);
  });

  it("is neither for a link between two Todos no calendar plans, and both for one to a Todo with a fixed time", async () => {
    const [a, b, c, d] = [await todo("A"), await todo("B"), await todo("C"), await todo("D")];
    await link(a, b);
    await expectStatus(write(d, undefined, { fixedStart: at(MONDAY, "15:00"), fixedDurationMin: 30 }), 200);
    await link(c, d);
    await close(a, "cancelled");
    await close(c, "cancelled");
    expect(await atRisk()).toEqual([`${d} ${c}`]);
    expect((await onDesk()).filter(([, lane]) => lane === "held")).toEqual([[d, "held"]]);
    await unlink(c, d);
    expect(await atRisk()).toEqual([]);
  });

  it("is told once for a repeat, however many days it has", async () => {
    const before = await todo("Write");
    const practice = await repeat("Practice", { stackLimit: 3, leadMin: 3 * 24 * 60 });
    await repeatOrder(practice.id, before, "must_after");
    await close(before, "cancelled");
    expect(await atRisk()).toEqual([`${practice.id} ${before}`]);
    const days = db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start").pluck().all(practice.id) as string[];
    expect(days.length).toBeGreaterThan(1);
    // Each day is at risk of its deadline as well, which is what its lane then says; the repeat asks once, on its first day.
    const { heldTodoIds } = await import("../orders/held.js");
    expect(heldTodoIds(db, "@operator", Date.now())).toEqual([days[0]]);
    expect((await onDesk()).map(([id]) => id)).toContain(days[0]);
  });

  it("can still be worked on, marked done and closed", async () => {
    const { later } = await held();
    for (const status of ["executing", "done"]) await expectStatus(call("POST", `/api/work-items/${later}/status`, { status }), 200);
    const other = await held("link");
    await expectStatus(call("POST", `/api/work-items/${other.later}/status`, { status: "cancelled" }), 200);
  });
});
