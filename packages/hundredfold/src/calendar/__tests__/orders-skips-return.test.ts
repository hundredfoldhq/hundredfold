/**
 * Opening a skipped earlier one again brings that day's later one back as it was (specs/024-calendar-order, T041; FR-032,
 * research R6).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, MONDAY, NOTHING, startSkips, TUESDAY, type Skips } from "./orders-skips-rig.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-order-return-"));

vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: async () => ({ ok: true, dispatched: true, session: { id: "counted-only" } }) }));

let s: Skips;
beforeAll(async () => {
  s = await startSkips();
}, 60_000);
afterAll(async () => { await s.close(); });
beforeEach(async () => { await s.clean(); });

/** "Practice" must come after "Warm-up", today's Todo of each made. */
async function pair(extra: Record<string, unknown> = {}, earlierExtra: Record<string, unknown> = {}) {
  const earlier = await s.repeat("Warm-up", "operator", earlierExtra);
  const later = await s.repeat("Practice", "operator", extra);
  await s.order(later, earlier);
  await s.quiet();
  return { earlier, later, E: s.today(earlier), L: s.today(later) };
}

async function skipAndSettle(who: "operator" | "member", todoId: string) {
  await s.skip(who, todoId);
  await s.quiet();
  s.sweep();
  await s.quiet();
}

async function reopenAndSettle(who: "operator" | "member", todoId: string) {
  await s.reopen(who, todoId);
  await s.quiet();
  s.sweep();
  await s.quiet();
}

const spans = (todoId: string): string[] =>
  s.h.db.prepare(`SELECT "start" || ' ' || "end" FROM calendar_work_blocks WHERE todo_id = ? ORDER BY "start"`).pluck().all(todoId) as string[];

async function loaded() {
  const parent = s.store.createWorkItem({ title: "Container", department: "ops" }).id;
  return { parent, extra: { board: undefined, parentId: parent, template: { title: "Practice", estimateMin: 1_200 } } };
}

describe("opening the earlier one again", () => {
  it("brings the later one back from the backlog, its occurrence open and not counted as opened again", async () => {
    const { later, E, L } = await pair();
    await skipAndSettle("operator", E);
    expect(s.statusOf(L)).toBe("cancelled");
    await reopenAndSettle("operator", E);
    expect(s.statusOf(L)).toBe("backlog");
    expect(s.days(later)[0]).toMatchObject({ outcome: null, closedAt: null, reopenedAt: null });
    expect(s.eventsOf(L).at(-1)!.detail).toMatchObject({ undoneClose: expect.any(String) });
  });

  it("brings a blocked one back blocked, with its block record and the sprint it was in", async () => {
    const { E, L } = await pair();
    const sprint = await s.ok(s.h.operator("POST", "/api/sprints", { name: "Week one", startDate: MONDAY, endDate: "2027-01-10" }), 201);
    await s.ok(s.h.operator("PUT", `/api/work-items/${L}/sprint`, { sprint: sprint.sprint?.id ?? sprint.id }));
    s.transition(L, "blocked", "operator", { human: true, blockKind: "needs_input", stopCause: { unblockHint: { what: "Ask", who: "you" } } });
    await s.quiet();
    const kept = () => ({
      block: s.h.db.prepare("SELECT * FROM work_item_blocks WHERE work_item_id = ?").get(L),
      sprint: s.h.db.prepare("SELECT sprint_id FROM work_item_sprints WHERE work_item_id = ?").pluck().all(L),
      // What it says, not when the row was written, which is now.
      cause: s.h.db.prepare("SELECT parked_until, unblock_what, unblock_who FROM work_item_stop_cause WHERE work_item_id = ?").get(L),
    });
    const before = kept();
    await skipAndSettle("operator", E);
    expect(s.statusOf(L)).toBe("cancelled");
    await reopenAndSettle("operator", E);
    expect(s.statusOf(L)).toBe("blocked");
    expect(kept()).toEqual(before);
  });

  it("puts its blocks back where that time is still free", async () => {
    const { E, L } = await pair({ template: { title: "Practice", estimateMin: 60, preferredTime: "11:00" } });
    const planned = spans(L);
    expect(planned).toHaveLength(1);
    await skipAndSettle("operator", E);
    expect(spans(L)).toEqual([]);
    await reopenAndSettle("operator", E);
    expect(spans(L)).toEqual(planned);
  });

  it("plans it elsewhere where something has taken its time", async () => {
    const { E, L } = await pair({ template: { title: "Practice", estimateMin: 60, preferredTime: "11:00" } });
    const [before] = spans(L);
    await skipAndSettle("operator", E);
    const [start, end] = before!.split(" ");
    await s.ok(s.h.operator("POST", "/api/calendar/busy", { start, end }), 201);
    await reopenAndSettle("operator", E);
    expect(s.statusOf(L)).toBe("backlog");
    expect(spans(L)).toHaveLength(1);
    expect(spans(L)[0]).not.toBe(before);
  });

  it("skips it as usual the next day", async () => {
    const { later, E, L } = await pair();
    await skipAndSettle("operator", E);
    await reopenAndSettle("operator", E);
    vi.setSystemTime(new Date(at(TUESDAY, "00:30")));
    s.sweep();
    expect(s.days(later)[0]).toMatchObject({ todoId: L, outcome: "skipped" });
  });

  it("follows a chain", async () => {
    const [a, b, c] = [await s.repeat("First"), await s.repeat("Second"), await s.repeat("Third")];
    await s.order(b, a);
    await s.order(c, b);
    await s.quiet();
    await skipAndSettle("operator", s.today(a));
    await reopenAndSettle("operator", s.today(a));
    expect([s.statusOf(s.today(b)), s.statusOf(s.today(c))]).toEqual(["backlog", "backlog"]);
  });

  it("leaves a day skipped, and untouched, while another earlier one of it is still skipped", async () => {
    const [a, b, later] = [await s.repeat("Warm-up"), await s.repeat("Set up"), await s.repeat("Practice")];
    await s.order(later, a);
    await s.order(later, b);
    await s.quiet();
    const [A, B, L] = [s.today(a), s.today(b), s.today(later)];
    await skipAndSettle("operator", A);
    await skipAndSettle("operator", B);
    const before = s.eventsOf(L).length;
    await reopenAndSettle("operator", A);
    expect([s.statusOf(L), s.eventsOf(L).length]).toEqual(["cancelled", before]);
    await reopenAndSettle("operator", B);
    expect(s.statusOf(L)).toBe("backlog");
  });

  it.each(["removed", "set aside"])("brings it back though the order was %s in between", async (how) => {
    const { later, E, L } = await pair();
    await skipAndSettle("operator", E);
    const { orders } = (await s.ok(s.h.operator("GET", "/api/calendar/series"))).series.find((row: { id: string }) => row.id === later);
    const op = how === "removed" ? "remove" : "set_aside";
    await s.ok(s.h.operator("PATCH", `/api/calendar/series/${later}`, { orders: [{ do: op, order: orders.after[0].id }] }));
    await reopenAndSettle("operator", E);
    expect(s.statusOf(L)).toBe("backlog");
  });

  it("leaves a skippable one skipped once its period is over, and brings a must-do one back", async () => {
    for (const [kind, expected] of [["skippable", "cancelled"], ["must_do", "backlog"]] as const) {
      await s.clean();
      const { E, L } = await pair({ kind }, { kind: "must_do" });
      await skipAndSettle("operator", E);
      vi.setSystemTime(new Date(at(TUESDAY, "00:30")));
      await reopenAndSettle("operator", E);
      expect([kind, s.statusOf(L)]).toEqual([kind, expected]);
    }
  });

  it("brings it back long after, as the Todo that was opened again asks", async () => {
    const { earlier, E, L } = await pair({ kind: "must_do" }, { kind: "must_do", stackLimit: 100 });
    await skipAndSettle("operator", E);
    vi.setSystemTime(new Date("2027-02-03T10:00:00.000Z"));
    // Only the sweep the reopening asks for: the full one looks back a fortnight.
    s.sweep();
    expect(s.statusOf(L)).toBe("cancelled");
    s.transition(E, "backlog", "operator", { human: true });
    s.series.sweepOneSeries({ db: s.h.db, config: s.h.context.getConfig(), now: Date.now() }, earlier, { raisedBy: E });
    expect(s.statusOf(L)).toBe("backlog");
  });

  it("leaves one a person cancelled themselves cancelled", async () => {
    const { E, L } = await pair();
    await skipAndSettle("operator", L);
    await skipAndSettle("operator", E);
    await reopenAndSettle("operator", E);
    expect(s.statusOf(L)).toBe("cancelled");
  });
});

/** What `who`'s own reopening of a later one they skipped sets off. */
async function byHand(who: "operator" | "member") {
  const { parent, extra } = await loaded();
  const later = await s.repeat("Practice", "operator", extra);
  await s.quiet();
  const L = s.today(later);
  await skipAndSettle(who, L);
  s.forget();
  await reopenAndSettle(who, L);
  return s.setOff(L, parent);
}

/** What it sets off when `who` reopens the earlier one and the later comes back with it. */
async function withThePair(who: "operator" | "member") {
  const { parent, extra } = await loaded();
  const { E, L } = await pair(extra);
  await skipAndSettle(who, E);
  s.forget();
  await reopenAndSettle(who, E);
  expect(s.statusOf(L)).toBe("backlog");
  return s.setOff(L, parent);
}

describe("whose move the return is", () => {
  it.each(["operator", "member"] as const)("sets off what the %s's own reopening would, and no more", async (who) => {
    const own = await byHand(who);
    await s.clean();
    expect(await withThePair(who)).toEqual(own);
    if (who === "operator") expect(own).toMatchObject({ automations: 1, boardHooks: 1, atRiskHooks: 1 });
    else expect(own).toEqual(NOTHING);
  });

  it("is the member's where they reopen a day of their own repeat that the operator's comes after", async () => {
    const { parent, extra } = await loaded();
    const earlier = await s.repeat("Warm-up", "member");
    const later = await s.repeat("Practice", "operator", extra);
    s.orderRow(later, earlier);
    await s.quiet();
    const [E, L] = [s.today(earlier), s.today(later)];
    await s.ok(s.h.as(s.mia, "POST", `/api/calendar/occurrences/${E}/skip`, {}));
    await s.quiet();
    expect(s.statusOf(L)).toBe("cancelled");
    s.forget();
    await s.ok(s.h.as(s.mia, "POST", `/api/member/todos/${E}/status`, { status: "backlog" }));
    await s.quiet();
    s.sweep();
    await s.quiet();
    expect(s.statusOf(L)).toBe("backlog");
    expect(s.setOff(L, parent)).toEqual(NOTHING);
  });
});

// Last in the file: it stops the repair service for good.
describe("a gateway that stopped between the two moves", () => {
  it("is caught up with by the next sweep, and a second sweep changes nothing", async () => {
    const { E, L } = await pair();
    await skipAndSettle("operator", E);
    // From here on nothing hears of a move, as though the gateway had stopped straight after the first one.
    s.repair.stop();
    await s.reopen("operator", E);
    await s.quiet();
    expect(s.statusOf(L)).toBe("cancelled");
    s.sweep();
    expect(s.statusOf(L)).toBe("backlog");
    const rows = () => [s.h.db.prepare("SELECT COUNT(*) FROM calendar_changes").pluck().get(), s.eventsOf(L).length];
    const before = rows();
    s.sweep();
    expect(rows()).toEqual(before);
  });
});
