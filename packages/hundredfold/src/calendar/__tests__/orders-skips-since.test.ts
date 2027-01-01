/**
 * An order takes days with it only for what is skipped from then on (specs/024-calendar-order, FR-031 and research R6): a
 * day whose earlier one was skipped or cancelled before the order counted as "Must come after" goes ahead.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MONDAY, startSkips, type Skips } from "./orders-skips-rig.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-order-since-"));

vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: async () => ({ ok: true, dispatched: true, session: { id: "counted-only" } }) }));

let s: Skips;
beforeAll(async () => {
  s = await startSkips();
}, 60_000);
afterAll(async () => { await s.close(); });
beforeEach(async () => { await s.clean(); });

const DAY = 24 * 60;
const mustDo = (daysAhead: number) => ({ kind: "must_do", leadMin: daysAhead * DAY, stackLimit: 20 });

/** "Warm-up" and "Practice" with today's and tomorrow's Todos made, and no order yet. */
async function twoDays() {
  const earlier = await s.repeat("Warm-up", "operator", mustDo(1));
  const later = await s.repeat("Practice", "operator", mustDo(1));
  await s.quiet();
  expect([s.days(earlier).length, s.days(later).length]).toEqual([2, 2]);
  return { earlier, later };
}

async function settled(): Promise<void> {
  await s.quiet();
  s.sweep();
  await s.quiet();
}

const skip = async (todoId: string) => {
  await s.skip("operator", todoId);
  await settled();
};

const theOrder = async (later: string): Promise<string> =>
  (await s.ok(s.h.operator("GET", "/api/calendar/series"))).series.find((row: { id: string }) => row.id === later).orders.after[0].id;

/** One operation on the later repeat's only order; the clock moves on, as it does after an order is set. */
async function change(later: string, op: "remove" | "set_aside" | "count"): Promise<string> {
  const order = await theOrder(later);
  vi.setSystemTime(Date.now() + 1_000);
  await s.ok(s.h.operator("PATCH", `/api/calendar/series/${later}`, { orders: [{ do: op, order }] }));
  vi.setSystemTime(Date.now() + 1_000);
  return order;
}

const statuses = (seriesId: string): string[] => s.days(seriesId).map((day) => s.statusOf(day.todoId));

/** Today's earlier one was skipped before what was just done, so both of the later days are open; tomorrow's is skipped now. */
async function onlySkipsFromNowOn({ earlier, later }: { earlier: string; later: string }): Promise<void> {
  await settled();
  expect(statuses(later)).toEqual(["backlog", "backlog"]);
  await skip(s.days(earlier)[1]!.todoId);
  expect(statuses(later)).toEqual(["backlog", "cancelled"]);
}

describe("an order with no date to count from", () => {
  it("takes no day where it does not count now, and any where it is a link", async () => {
    const { takesLaterDay } = await import("../orders/rows.js");
    expect(takesLaterDay({ mustSince: null }, "2027-01-04T08:00:00.000Z")).toBe(false);
    expect(takesLaterDay({}, "2027-01-04T08:00:00.000Z")).toBe(true);
  });
});

describe("setting an order", () => {
  /** The days of `seriesId` the calendar shows as still to come, over this week. */
  const toCome = async (seriesId: string): Promise<string[]> =>
    ((await s.ok(s.h.operator("GET", `/api/calendar?from=${MONDAY}&to=2027-01-10`))).previews as Array<{ seriesId: string; date: string }>)
      .filter((one) => one.seriesId === seriesId).map((one) => one.date).sort();

  it("skips nothing for what was skipped before it, and hides no day to come for it", async () => {
    const earlier = await s.repeat("Warm-up", "operator", mustDo(5));
    const later = await s.repeat("Practice", "operator", mustDo(2));
    await s.quiet();
    for (const day of s.days(earlier)) await skip(day.todoId);
    const before = await toCome(later);
    expect(before).toEqual(expect.arrayContaining(["2027-01-07", "2027-01-08", "2027-01-09"]));
    await s.order(later, earlier);
    await settled();
    expect(statuses(later)).toEqual(["backlog", "backlog", "backlog"]);
    expect(await toCome(later)).toEqual(before);
  });

  it("hides a day to come for one skipped after it", async () => {
    const earlier = await s.repeat("Warm-up", "operator", mustDo(5));
    const later = await s.repeat("Practice", "operator", mustDo(2));
    await s.quiet();
    await s.order(later, earlier);
    await settled();
    const thursday = s.days(earlier).find((day) => day.date === "2027-01-07")!;
    expect(await toCome(later)).toContain("2027-01-07");
    await skip(thursday.todoId);
    expect(await toCome(later)).not.toContain("2027-01-07");
  });

  it("then skips the pair of each earlier one skipped", async () => {
    const pair = await twoDays();
    await skip(s.today(pair.earlier));
    await s.order(pair.later, pair.earlier);
    await onlySkipsFromNowOn(pair);
  });

  it("does the same where \"Comes after\" is changed to \"Must come after\"", async () => {
    const pair = await twoDays();
    await s.order(pair.later, pair.earlier, "after");
    await skip(s.today(pair.earlier));
    await s.order(pair.later, pair.earlier, "must_after");
    await onlySkipsFromNowOn(pair);
  });

  it("does the same where one set aside is counted again", async () => {
    const pair = await twoDays();
    await s.order(pair.later, pair.earlier);
    await change(pair.later, "set_aside");
    await skip(s.today(pair.earlier));
    await change(pair.later, "count");
    await onlySkipsFromNowOn(pair);
  });

  it("does the same where it was removed and set anew", async () => {
    const pair = await twoDays();
    await s.order(pair.later, pair.earlier);
    await change(pair.later, "remove");
    await skip(s.today(pair.earlier));
    await s.order(pair.later, pair.earlier);
    await onlySkipsFromNowOn(pair);
  });

  it.each(["earlier", "later"] as const)("does the same where the %s repeat started an agent for a while, and the order counts again by itself", async (which) => {
    const pair = await twoDays();
    await s.order(pair.later, pair.earlier);
    const title = which === "earlier" ? "Warm-up" : "Practice";
    const save = async (extra: Record<string, unknown>) => {
      vi.setSystemTime(Date.now() + 1_000);
      await s.ok(s.h.operator("PATCH", `/api/calendar/series/${pair[which]}`, { template: { title, estimateMin: 30, ...extra } }));
      vi.setSystemTime(Date.now() + 1_000);
    };
    await save({ assignee: "alice", autoStart: true });
    await skip(s.today(pair.earlier));
    expect(statuses(pair.later)).toEqual(["backlog", "backlog"]);
    await save({ assignee: null, autoStart: false });
    await onlySkipsFromNowOn(pair);
  });

  it("changes nothing by setting the same again on one that counts", async () => {
    const { earlier, later } = await twoDays();
    await s.order(later, earlier);
    // Skipped, and nothing has looked yet when the same order is sent again.
    expect(s.series.skipByHand(s.h.db, { actor: "@operator", source: "web" }, s.today(earlier)).ok).toBe(true);
    await s.order(later, earlier);
    await settled();
    expect(statuses(later)).toEqual(["cancelled", "backlog"]);
  });

  it("holds no day back for an earlier one that was skipped before it", async () => {
    const [a, b] = [await s.repeat("Warm-up"), await s.repeat("Set up")];
    const later = await s.repeat("Practice", "operator", mustDo(0));
    await s.order(later, a);
    await s.quiet();
    const [A, B, L] = [s.today(a), s.today(b), s.today(later)];
    await skip(A);
    await skip(B);
    await s.order(later, b);
    await s.reopen("operator", A);
    await settled();
    expect(s.statusOf(L)).toBe("backlog");
  });

  it("is not undone from the list of changes, so no Undo drops a day", async () => {
    const pair = await twoDays();
    await skip(s.today(pair.earlier));
    await s.order(pair.later, pair.earlier);
    await change(pair.later, "set_aside");
    const rows = s.h.db.prepare("SELECT id FROM calendar_changes WHERE json_extract(after, '$.order') IS NOT NULL").pluck().all() as string[];
    expect(rows).toHaveLength(2);
    for (const id of rows) {
      const reply = await s.h.operator("POST", `/api/calendar/changes/${id}/undo`, {});
      expect([reply.status, reply.body.code]).toEqual([409, "calendar_change_not_undoable"]);
    }
    await settled();
    expect(statuses(pair.later)).toEqual(["backlog", "backlog"]);
  });
});
