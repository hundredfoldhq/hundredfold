/**
 * The edges of skipping a pair and bringing it back (specs/024-calendar-order, T040 and T041; research R6): whose move a
 * return is with several earlier repeats, a repeat that was deleted, a start that has passed, work that has paused, a day
 * skipped long ago, and what is left alone.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, MONDAY, NOTHING, startSkips, TUESDAY, type Skips } from "./orders-skips-rig.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-order-edges-"));

vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: async () => ({ ok: true, dispatched: true, session: { id: "counted-only" } }) }));

let s: Skips;
beforeAll(async () => {
  s = await startSkips();
}, 60_000);
afterAll(async () => { await s.close(); });
beforeEach(async () => { await s.clean(); });

/** "Practice" must come after "Warm-up", today's Todo of each made. */
async function pair(extra: Record<string, unknown> = {}) {
  const earlier = await s.repeat("Warm-up");
  const later = await s.repeat("Practice", "operator", extra);
  await s.order(later, earlier);
  await s.quiet();
  return { earlier, later, E: s.today(earlier), L: s.today(later) };
}

/** "Practice" must come after both "Warm-up" and "Set up". */
async function twoBefore(extra: Record<string, unknown> = {}) {
  const [a, b] = [await s.repeat("Warm-up", "operator", extra), await s.repeat("Set up", "operator", extra)];
  const later = await s.repeat("Practice", "operator", extra);
  await s.order(later, a);
  await s.order(later, b);
  await s.quiet();
  return { a, b, later, A: s.today(a), B: s.today(b), L: s.today(later) };
}

async function settled(): Promise<void> {
  await s.quiet();
  s.sweep();
  await s.quiet();
}

/** Move a Todo as the write under every route does, a second after the last move, and let what follows run. */
async function move(todoId: string, to: Parameters<Skips["transition"]>[1], actor = "operator", opts: Parameters<Skips["transition"]>[3] = {}) {
  vi.setSystemTime(Date.now() + 1_000);
  s.transition(todoId, to, actor, { human: true, ...opts });
  await settled();
}

const skip = async (todoId: string, who: "operator" | "member" = "operator") => {
  await s.skip(who, todoId);
  await settled();
};
const reopen = async (todoId: string, who: "operator" | "member" = "operator") => {
  await s.reopen(who, todoId);
  await settled();
};

const later = (todoId: string) => s.eventsOf(todoId).at(-1)!;
const authors = (seriesId: string): string[] =>
  s.h.db.prepare("SELECT actor FROM calendar_changes WHERE entity = 'series' AND entity_id = ? AND json_extract(after, '$.skipped') IS NOT NULL").pluck().all(seriesId) as string[];
const armed = async (todoId: string) => (await import("../../work-items/dispatch-schedule.js")).armedDispatchOf(s.h.db, todoId);

describe("whose move a return with several earlier ones is", () => {
  it("is that of whoever opened the last of them again, though the skip was for another's", async () => {
    const parent = s.store.createWorkItem({ title: "Container", department: "ops" }).id;
    const { A, B, L } = await twoBefore({ board: undefined, parentId: parent });
    await skip(A);
    await skip(B, "member");
    await reopen(A);
    expect(s.statusOf(L)).toBe("cancelled");
    s.forget();
    await reopen(B, "member");
    expect(s.statusOf(L)).toBe("backlog");
    expect(later(L).actor).toBe(`user:${s.mia.userId}`);
    expect(s.setOff(L, parent)).toEqual(NOTHING);
  });
});

describe("a later repeat that was deleted", () => {
  const remove = async (seriesId: string) => {
    vi.setSystemTime(Date.now() + 1_000);
    return s.ok(s.h.operator("DELETE", `/api/calendar/series/${seriesId}`));
  };

  it("keeps the open Todo it left when the earlier one is skipped", async () => {
    const { later: series, E, L } = await pair();
    await remove(series);
    await skip(E);
    expect(s.statusOf(L)).toBe("backlog");
  });

  it("is not given back the Todo that was skipped before it was deleted", async () => {
    const { later: series, E, L } = await pair();
    await skip(E);
    await remove(series);
    await reopen(E);
    expect(s.statusOf(L)).toBe("cancelled");
  });
});

describe("a start set on the later one", () => {
  async function skippedWithAStart() {
    const { E, L } = await pair();
    const { writeWorkItemStartAt } = await import("../../work-items/start-date.js");
    const { armDispatchSchedule } = await import("../../work-items/dispatch-schedule.js");
    const { writeDateOnly } = await import("../precision.js");
    writeWorkItemStartAt(s.h.db, L, at(MONDAY, "14:00"));
    writeDateOnly(s.h.db, L, "start", false);
    armDispatchSchedule(s.h.db, L, "operator", null);
    await skip(E);
    expect(await armed(L)).toBeUndefined();
    return { E, L };
  }

  it("is armed again when the day is brought back before it", async () => {
    const { E, L } = await skippedWithAStart();
    vi.setSystemTime(new Date(at(MONDAY, "12:00")));
    await reopen(E);
    expect(await armed(L)).toMatchObject({ at: at(MONDAY, "14:00"), armedBy: "operator" });
  });

  it("is not armed again once it has passed, and the Todo says so", async () => {
    const { E, L } = await skippedWithAStart();
    vi.setSystemTime(new Date(at(MONDAY, "16:00")));
    await reopen(E, "operator");
    expect(s.statusOf(L)).toBe("backlog");
    expect(await armed(L)).toBeUndefined();
    const said = s.eventsOf(L).filter((event) => event.kind === "dispatch_schedule_skipped");
    expect(said).toHaveLength(1);
    expect(said[0]!.detail).toMatchObject({ at: at(MONDAY, "14:00"), reason: expect.stringContaining("press Dispatch") });
  });
});

describe("work that was under way when the earlier one was cancelled", () => {
  it.each(["blocked", "backlog"] as const)("stays open after it goes to %s", async (state) => {
    const { E, L } = await pair();
    await move(L, "executing");
    await skip(E);
    await move(L, state, "operator", state === "blocked" ? { blockKind: "needs_input" } : {});
    expect(s.statusOf(L)).toBe(state);
  });

  it("stays open where it started after the cancel and before anything looked", async () => {
    const { E, L } = await pair();
    expect(s.series.skipByHand(s.h.db, { actor: "@operator", source: "web" }, E).ok).toBe(true);
    s.transition(L, "executing", "operator", { human: true });
    s.transition(L, "backlog", "operator", { human: true });
    await settled();
    expect(s.statusOf(L)).toBe("backlog");
  });

  it("is skipped where it had stopped before the earlier one was cancelled", async () => {
    const { E, L } = await pair();
    await move(L, "executing");
    await move(L, "backlog");
    await skip(E);
    expect(s.statusOf(L)).toBe("cancelled");
  });
});

describe("a day skipped long ago", () => {
  it("comes back when the last earlier one is opened again, though the skip was for another", async () => {
    const { a, b, A, B, L } = await twoBefore({ kind: "must_do", stackLimit: 100 });
    await skip(A);
    vi.setSystemTime(new Date(at("2027-01-09", "10:00")));
    await skip(B);
    vi.setSystemTime(new Date(at("2027-01-10", "10:00")));
    await reopen(A);
    expect(s.statusOf(L)).toBe("cancelled");
    vi.setSystemTime(new Date(at("2027-02-03", "10:00")));
    s.transition(B, "backlog", "operator", { human: true });
    s.series.sweepOneSeries({ db: s.h.db, config: s.h.context.getConfig(), now: Date.now() }, b, { raisedBy: B });
    expect([a, s.statusOf(L)]).toEqual([a, "backlog"]);
  });
});

describe("a day skipped long ago, where only the earlier one still says what it was for", () => {
  const monthLater = () => vi.setSystemTime(new Date(at("2027-02-03", "10:00")));
  /** Opened again, and looked at at once by the one look that asks for it, before anything else has run. */
  function reopenAndLook(seriesId: string, todoId: string): void {
    s.transition(todoId, "backlog", "operator", { human: true });
    s.series.sweepOneSeries({ db: s.h.db, config: s.h.context.getConfig(), now: Date.now() }, seriesId, { raisedBy: todoId });
  }

  it("comes back though the order has been removed since", async () => {
    const { earlier, later: series, E, L } = await pair({ kind: "must_do" });
    await skip(E);
    const { orders } = (await s.ok(s.h.operator("GET", "/api/calendar/series"))).series.find((row: { id: string }) => row.id === series);
    await s.ok(s.h.operator("PATCH", `/api/calendar/series/${series}`, { orders: [{ do: "remove", order: orders.after[0].id }] }));
    await settled();
    monthLater();
    reopenAndLook(earlier, E);
    expect(s.statusOf(L)).toBe("backlog");
  });

  it("brings a whole chain back in that one look", async () => {
    const extra = { kind: "must_do", stackLimit: 100 };
    const [a, b, c] = [await s.repeat("First", "operator", extra), await s.repeat("Second", "operator", extra), await s.repeat("Third", "operator", extra)];
    await s.order(b, a);
    await s.order(c, b);
    await s.quiet();
    const [A, B, C] = [s.today(a), s.today(b), s.today(c)];
    await skip(A);
    expect([s.statusOf(B), s.statusOf(C)]).toEqual(["cancelled", "cancelled"]);
    monthLater();
    reopenAndLook(a, A);
    expect([s.statusOf(B), s.statusOf(C)]).toEqual(["backlog", "backlog"]);
  });
});

describe("what is left alone", () => {
  it("drops nothing under \"Comes after\" where other repeats are under \"Must come after\"", async () => {
    await pair();
    const [earlier, after] = [await s.repeat("Sweep"), await s.repeat("Mop")];
    await s.order(after, earlier, "after");
    await s.quiet();
    await skip(s.today(earlier));
    expect(s.statusOf(s.today(after))).toBe("backlog");
  });

  it("does not move a day of a repeat whose calendar is off, either way", async () => {
    const earlier = await s.repeat("Warm-up");
    const after = await s.repeat("Practice", "member");
    s.orderRow(after, earlier);
    await s.quiet();
    const [E, L] = [s.today(earlier), s.today(after)];
    const turn = (enabled: boolean) => s.ok(s.h.as(s.mia, "PATCH", "/api/calendar/settings", { enabled }));
    await turn(false);
    await skip(E);
    expect(s.statusOf(L)).toBe("backlog");
    await turn(true);
    s.sweep();
    expect(s.statusOf(L)).toBe("cancelled");
    await turn(false);
    await reopen(E);
    expect(s.statusOf(L)).toBe("cancelled");
    await turn(true);
  });

  it("does not move a day of a repeat whose owner is disabled", async () => {
    const earlier = await s.repeat("Warm-up");
    const after = await s.repeat("Practice", "member");
    s.orderRow(after, earlier);
    await s.quiet();
    const L = s.today(after);
    const users = await import("../../accounts/users.js");
    users.updateUser(s.h.db, s.mia.userId, { status: "disabled" });
    try {
      await skip(s.today(earlier));
      expect(s.statusOf(L)).toBe("backlog");
    } finally {
      users.updateUser(s.h.db, s.mia.userId, { status: "active" });
    }
  });

  it("makes no move on a skippable day whose period is over, rather than one the calendar would take back", async () => {
    const { E, L } = await pair();
    await skip(E);
    const moves = () => s.eventsOf(L).filter((event) => event.toStatus !== null).length;
    const before = moves();
    vi.setSystemTime(new Date(at(TUESDAY, "00:30")));
    await reopen(E);
    expect(moves()).toBe(before);
  });
});

describe("what a member's list of repeats says of an earlier one on a calendar that is not theirs", () => {
  it("is null, though they may open that day's Todo", async () => {
    const earlier = await s.repeat("Warm-up");
    const after = await s.repeat("Practice", "member");
    s.orderRow(after, earlier);
    await s.quiet();
    const [E, L] = [s.today(earlier), s.today(after)];
    await skip(E);
    const { series } = await s.ok(s.h.as(s.mia, "GET", "/api/calendar/series"));
    const day = (series as Array<{ occurrences: Array<{ todoId: string }> }>).flatMap((row) => row.occurrences).find((one) => one.todoId === L);
    expect(day).toHaveProperty("skippedFor", null);
    // The Todo itself is theirs to open, and its history says so.
    const { events } = await s.ok(s.h.as(s.mia, "GET", `/api/member/todos/${L}`));
    expect((events as Array<{ toStatus: string | null; detail: Record<string, unknown> }>).find((event) => event.toStatus === "cancelled")!.detail)
      .toHaveProperty("skippedFor", E);
  });
});

describe("what the later one's skip says of who did it", () => {
  it("passes on the employee a move was made by and for", async () => {
    const { E, L } = await pair();
    const session = s.session("relay");
    await move(E, "cancelled", `session:${session}`, { detail: { actorEmployee: "alice", asOperatorEmployee: "alice" } });
    expect(later(L)).toMatchObject({ actor: `session:${session}`, detail: { skippedFor: E, actorEmployee: "alice", asOperatorEmployee: "alice" } });
  });

  it("passes on whom a move with no session behind it was for, who is named in the change log", async () => {
    const { later: series, E, L } = await pair();
    await move(E, "cancelled", "alice", { detail: { onBehalfOf: `user:${s.mia.userId}` } });
    expect(later(L).detail).toMatchObject({ skippedFor: E, onBehalfOf: `user:${s.mia.userId}` });
    expect(authors(series)).toEqual([`user:${s.mia.userId}`]);
  });

  it("names the operator in the change log as a person is named there, not as the system", async () => {
    const { later: series, E } = await pair();
    await move(E, "cancelled", "operator");
    expect(authors(series)).toEqual(["@operator"]);
  });

  it("counts a must-do day a person dropped as skipped by a person", async () => {
    const { later: series, E } = await pair({ kind: "must_do" });
    await skip(E);
    expect(s.days(series)[0]).toMatchObject({ outcome: "skipped_by_person" });
  });
});
