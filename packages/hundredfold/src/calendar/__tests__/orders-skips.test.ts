/**
 * Between two repeats under "Must come after", skipping one day's earlier Todo skips that day's later one and nothing else
 * (specs/024-calendar-order, T040; FR-031, research R6).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, NOTHING, startSkips, TUESDAY, type Skips, type Who } from "./orders-skips-rig.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-order-skips-"));

vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: async () => ({ ok: true, dispatched: true, session: { id: "counted-only" } }) }));

let s: Skips;
beforeAll(async () => {
  s = await startSkips();
}, 60_000);
afterAll(async () => { await s.close(); });
beforeEach(async () => { await s.clean(); });

/** "Practice" must come after "Warm-up", today's Todo of each made. */
async function pair(extra: Record<string, unknown> = {}, earlierBy: "operator" | "member" = "operator") {
  const earlier = await s.repeat("Warm-up", earlierBy);
  const later = await s.repeat("Practice", "operator", extra);
  if (earlierBy === "operator") await s.order(later, earlier);
  else s.orderRow(later, earlier);
  await s.quiet();
  return { earlier, later, E: s.today(earlier), L: s.today(later) };
}

const changesBy = (seriesId: string): string[] =>
  s.h.db.prepare("SELECT actor FROM calendar_changes WHERE entity = 'series' AND entity_id = ? AND json_extract(after, '$.skipped') IS NOT NULL").pluck().all(seriesId) as string[];

describe("skipping the earlier one of a pair", () => {
  it("skips that day's later one, saying why in the Todo's history and in its row of the change log", async () => {
    const { later, E, L } = await pair();
    await s.skip("operator", E);
    await s.quiet();
    expect(s.statusOf(L)).toBe("cancelled");
    expect(s.days(later)[0]).toMatchObject({ outcome: "skipped", reopenedAt: null });
    expect(s.eventsOf(L).at(-1)!.detail).toMatchObject({ skippedFor: E, skipped: true, reason: "The Todo it comes after was skipped" });
    expect(changesBy(later)).toEqual(["@operator"]);
  });

  it.each(["the sweep of that one repeat", "the full sweep"])("is done by %s, and a second sweep changes nothing", async (how) => {
    const { earlier, E, L } = await pair();
    expect(s.series.skipByHand(s.h.db, { actor: "@operator", source: "web" }, E).ok).toBe(true);
    const sweep = how === "the full sweep" ? s.sweep : () => s.sweepOne(earlier);
    expect(sweep().skipped).toBe(1);
    expect(s.statusOf(L)).toBe("cancelled");
    const rows = () => [s.h.db.prepare("SELECT COUNT(*) FROM calendar_changes").pluck().get(), s.eventsOf(L).length];
    const before = rows();
    expect(sweep().skipped).toBe(0);
    expect(rows()).toEqual(before);
  });

  it("is caught up with by the next sweep where nothing did it at the time", async () => {
    const earlier = await s.repeat("Warm-up");
    const later = await s.repeat("Practice");
    await s.skip("operator", s.today(earlier));
    await s.quiet();
    await s.order(later, earlier);
    s.sweep();
    expect(s.statusOf(s.today(later))).toBe("cancelled");
  });

  it("follows a chain in one sweep", async () => {
    const [a, b, c] = [await s.repeat("First"), await s.repeat("Second"), await s.repeat("Third")];
    await s.order(b, a);
    await s.order(c, b);
    await s.quiet();
    expect(s.series.skipByHand(s.h.db, { actor: "@operator", source: "web" }, s.today(a)).ok).toBe(true);
    expect(s.sweepOne(a).skipped).toBe(2);
    expect(s.eventsOf(s.today(c)).at(-1)!.detail).toMatchObject({ skippedFor: s.today(b) });
  });

  it("is the calendar's own where the calendar skipped the earlier one", async () => {
    const earlier = await s.repeat("Warm-up");
    const later = await s.repeat("Practice", "operator", { kind: "must_do" });
    await s.order(later, earlier);
    await s.quiet();
    const [E, L] = [s.today(earlier), s.today(later)];
    vi.setSystemTime(new Date(at(TUESDAY, "00:30")));
    s.sweep();
    expect(s.days(earlier)[0]).toMatchObject({ outcome: "skipped" });
    expect(s.days(later)[0]).toMatchObject({ todoId: L, outcome: "skipped" });
    expect(s.eventsOf(L).at(-1)).toMatchObject({ actor: "calendar", detail: { skippedFor: E } });
    expect(changesBy(later)).toEqual(["calendar"]);
  });

  it.each(["agent", "member's employee"] as const)("is written in the name of the %s who skipped it", async (who) => {
    const { later, E, L } = await pair();
    await s.skip(who, E);
    await s.quiet();
    const own = s.eventsOf(E).at(-1)!;
    expect(s.eventsOf(L).at(-1)).toMatchObject({ actor: own.actor, detail: { actorSessionId: own.detail!.actorSessionId } });
    expect(changesBy(later)).toEqual(["employee:alice"]);
  });

  it("leaves a later one that is being worked on, in review or has open sub-Todos, and one a person opened again", async () => {
    for (const state of ["executing", "in_review", "sub-Todo", "opened again"]) {
      await s.clean();
      const { later, E, L } = await pair();
      if (state === "executing") await s.ok(s.h.operator("PUT", `/api/work-items/${L}/status`, { status: "executing" }));
      if (state === "in_review") s.transition(L, "in_review", "session:someone");
      if (state === "sub-Todo") s.store.createWorkItem({ title: "Part", parentId: L });
      if (state === "opened again") {
        await s.skip("operator", E);
        await s.quiet();
        await s.reopen("operator", L);
      } else {
        await s.skip("operator", E);
      }
      await s.quiet();
      s.sweep();
      expect([state, s.statusOf(L) === "cancelled"]).toEqual([state, false]);
      expect(s.days(later)[0]!.closedAt).toBeNull();
    }
  });

  it("leaves a paused later repeat's open day as it is", async () => {
    const { later, E, L } = await pair();
    await s.ok(s.h.operator("PATCH", `/api/calendar/series/${later}`, { paused: true }));
    await s.skip("operator", E);
    await s.quiet();
    s.sweep();
    expect(s.statusOf(L)).toBe("backlog");
  });

  it("drops nothing under \"Comes after\"", async () => {
    const earlier = await s.repeat("Warm-up");
    const later = await s.repeat("Practice");
    await s.order(later, earlier, "after");
    await s.quiet();
    await s.skip("operator", s.today(earlier));
    await s.quiet();
    s.sweep();
    expect(s.statusOf(s.today(later))).toBe("backlog");
  });

  it("changes no other day (SC-006)", async () => {
    const earlier = await s.repeat("Warm-up", "operator", { leadMin: 1440 });
    const later = await s.repeat("Practice", "operator", { leadMin: 1440 });
    await s.order(later, earlier);
    await s.quiet();
    expect(s.days(later)).toHaveLength(2);
    const tomorrow = () => [s.days(earlier)[1], s.days(later)[1], s.store.getWorkItem(s.days(later)[1]!.todoId)!.version];
    const before = tomorrow();
    await s.skip("operator", s.today(earlier));
    await s.quiet();
    s.sweep();
    expect(s.statusOf(s.today(later))).toBe("cancelled");
    expect(tomorrow()).toEqual(before);
  });

  it("holds a one-off Todo that follows that day's Todo, and does not skip it", async () => {
    const earlier = await s.repeat("Warm-up");
    const E = s.today(earlier);
    const send = s.store.createWorkItem({ title: "Send", department: "ops" }).id;
    const { version } = await s.ok(s.h.operator("GET", `/api/work-items/${send}/schedule`));
    await s.ok(s.h.operator("PATCH", `/api/work-items/${send}/schedule`,
      { expectedVersion: version, autoSchedule: true, estimateMin: 30, orders: [{ do: "set", earlier: E, kind: "must_after" }] }));
    await s.skip("operator", E);
    await s.quiet();
    s.sweep();
    expect(s.statusOf(send)).toBe("backlog");
    expect((await s.ok(s.h.operator("GET", `/api/work-items/${send}/schedule`))).orders.held).toBe(true);
  });
});

/** A later one whose skip has something to set off: a parent to wake, and a place in the at-risk list to leave. */
async function loaded() {
  const parent = s.store.createWorkItem({ title: "Container", department: "ops" }).id;
  return { parent, extra: { board: undefined, parentId: parent, template: { title: "Practice", estimateMin: 1_200 } } };
}

/** What `who`'s own skip of the later one sets off. */
async function byHand(who: Who) {
  const { parent, extra } = await loaded();
  const later = await s.repeat("Practice", "operator", extra);
  await s.quiet();
  s.forget();
  await s.skip(who, s.today(later));
  await s.quiet();
  return s.setOff(s.today(later), parent);
}

/** What it sets off when `who` skips the earlier one and the later goes with it. */
async function withThePair(who: Who) {
  const { parent, extra } = await loaded();
  const { E, L } = await pair(extra);
  s.forget();
  await s.skip(who, E);
  await s.quiet();
  s.sweep();
  await s.quiet();
  expect(s.statusOf(L)).toBe("cancelled");
  return s.setOff(L, parent);
}

describe("whose move the later one's skip is", () => {
  it.each(["operator", "member", "member's employee", "agent"] as const)("sets off what the %s's own skip of it would, and no more", async (who) => {
    const own = await byHand(who);
    await s.clean();
    expect(await withThePair(who)).toEqual(own);
    if (who === "operator") expect(own).toMatchObject({ parentWake: true, automations: 1, boardHooks: 1, atRiskHooks: 1 });
    if (who === "member") expect(own).toEqual(NOTHING);
  });

  it.each(["operator", "member"] as const)("is the %s's along a chain too", async (who) => {
    const { parent, extra } = await loaded();
    const [a, b] = [await s.repeat("First"), await s.repeat("Second")];
    const c = await s.repeat("Third", "operator", extra);
    await s.order(b, a);
    await s.order(c, b);
    await s.quiet();
    s.forget();
    await s.skip(who, s.today(a));
    await s.quiet();
    s.sweep();
    await s.quiet();
    expect(s.statusOf(s.today(c))).toBe("cancelled");
    const off = s.setOff(s.today(c), parent);
    if (who === "member") expect(off).toEqual(NOTHING);
    else expect(off).toMatchObject({ parentWake: true, automations: 1, boardHooks: 1, atRiskHooks: 1 });
  });

  it("is the member's where the earlier repeat is on their own calendar and the later one on the operator's", async () => {
    const { parent, extra } = await loaded();
    const { E, L } = await pair(extra, "member");
    s.forget();
    await s.ok(s.h.as(s.mia, "POST", `/api/calendar/occurrences/${E}/skip`, {}));
    await s.quiet();
    s.sweep();
    await s.quiet();
    expect(s.statusOf(L)).toBe("cancelled");
    expect(s.setOff(L, parent)).toEqual(NOTHING);
  });
});

describe("what a board member reads of it", () => {
  it.each(["ops", "design"])("names the earlier Todo only to one who holds its board, else says null (%s)", async (board) => {
    const earlier = await s.repeat("Warm-up", "operator", { board });
    const later = await s.repeat("Practice");
    await s.order(later, earlier);
    const [E, L] = [s.today(earlier), s.today(later)];
    await s.skip("operator", E);
    await s.quiet();
    const { events } = await s.ok(s.h.as(s.mia, "GET", `/api/member/todos/${L}`));
    const skipped = (events as Array<{ toStatus: string | null; detail: Record<string, unknown> }>).find((event) => event.toStatus === "cancelled")!.detail;
    expect(skipped).toMatchObject({ reason: "The Todo it comes after was skipped" });
    expect(skipped).toHaveProperty("skippedFor", board === "ops" ? E : null);
  });
});
