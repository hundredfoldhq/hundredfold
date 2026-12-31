import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, makePrivate } from "../../__tests__/private-boards-fixture.js";
import { at, call, expectStatus, MONDAY, startCalendar, stopCalendar } from "../../__tests__/placement-harness.js";
import type { PlacerOrder } from "../../placer/types.js";
import { afters, clean, close, link, order, patchRepeat, repeat, repeatOrder, scheduleOf, todo, write } from "./harness.js";

/** Each order's state, and the facts the placer is given (data-model.md). 4 January 2027 is a Monday. */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let context: Harness["context"];
let resolve: typeof import("../resolve.js");
let states: typeof import("../states.js");
let ana: string;

beforeAll(async () => {
  ({ db, context } = await startCalendar());
  resolve = await import("../resolve.js");
  states = await import("../states.js");
  const { createUser } = await import("../../../accounts/users.js");
  ana = `user:${createUser(db, { email: "ana@example.test", displayName: "Ana", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id}`;
});
afterAll(stopCalendar);
beforeEach(() => {
  clean(db);
  clearPrivacy(db);
});

const calendarOrders = (coming?: Parameters<typeof resolve.calendarOrders>[0]["coming"], owner = "@operator", now = Date.now()) =>
  resolve.calendarOrders({ db, config: context.getConfig(), owner, now, coming });
const ordersFor = (later: string, coming?: Parameters<typeof calendarOrders>[0]): PlacerOrder[] =>
  calendarOrders(coming).orders.filter((one) => one.later === later);

const planned = async (title: string, fields: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Promise<string> => {
  const id = await todo(title, extra);
  await expectStatus(write(id, undefined, { autoSchedule: true, estimateMin: 60, ...fields }), 200);
  return id;
};
const LAST_MONTH = "2026-11-30";
/** A block of an hour, put there by hand. */
const block = async (todoId: string, day = MONDAY, time = "09:00") =>
  expectStatus(call("POST", "/api/calendar/blocks", { todoId, start: at(day, time), end: at(day, `${String(Number(time.slice(0, 2)) + 1).padStart(2, "0")}:00`) }), 201);
const due = (id: string, dueAt: string) =>
  db.prepare("UPDATE work_items SET due_at = ? WHERE id = ?").run(dueAt, id);

/** The state of the only order or link whose later one is `later`, or of it as it applies to one day. */
function state(later: string, day?: string): string {
  const world = states.orderWorld(db, Date.now());
  return world.stateOf(world.edges.find((edge) => edge.later === later)!, day);
}

describe("an order's state", () => {
  it("is gone once an end no longer exists or the earlier repeat was deleted", async () => {
    const [walk, run] = [await repeat("Walk"), await repeat("Run")];
    await repeatOrder(run.id, walk.id);
    expect(state(run.id)).toBe("counts");
    await expectStatus(call("DELETE", `/api/calendar/series/${walk.id}`, {}), 200);
    expect(state(run.id)).toBe("gone");
    const [a, b] = [await todo("Write"), await todo("Send")];
    await order(b, a);
    db.prepare("UPDATE calendar_orders SET earlier_id = 'PLA-99999' WHERE later_id = ?").run(b);
    expect(state(b)).toBe("gone");
    expect(ordersFor(b)).toEqual([]);
  });

  it.each(["after", "must_after"] as const)("is set_aside, then done, then cancelled or held, for %s", async (kind) => {
    const [a, b] = [await planned("Write"), await planned("Send")];
    await order(b, a, kind);
    await write(b, [{ do: "set_aside", order: a }]);
    expect(state(b)).toBe("set_aside");
    await write(b, [{ do: "count", order: a }]);
    await close(a, "done");
    expect(state(b)).toBe("done");
    expect(ordersFor(b)).toEqual([]);
    db.prepare("UPDATE work_items SET status = 'cancelled', closed_at = ? WHERE id = ?").run(new Date().toISOString(), a);
    expect(state(b)).toBe(kind === "after" ? "cancelled" : "held");
    expect(ordersFor(b)).toEqual(kind === "after" ? [] : [{ later: b, earlier: a, members: [], must: true, hold: true }]);
  });

  it("is takes_no_time while either repeat starts an agent", async () => {
    const [walk, run] = [await repeat("Walk"), await repeat("Run")];
    await repeatOrder(run.id, walk.id);
    await expectStatus(patchRepeat(walk.id, { template: { assignee: "route-worker", autoStart: true } }), 200);
    expect(state(run.id)).toBe("takes_no_time");
    expect(calendarOrders().orders).toEqual([]);
    await expectStatus(patchRepeat(walk.id, { template: { autoStart: false, assignee: null } }), 200);
    expect(state(run.id)).toBe("counts");
  });

  it("is above_or_below once one end is moved under the other", async () => {
    const [a, b] = [await todo("Trip"), await todo("Book")];
    await order(b, a);
    db.prepare("UPDATE work_items SET parent_id = ?, root_id = ?, depth = 1 WHERE id = ?").run(a, a, b);
    expect(state(b)).toBe("above_or_below");
  });

  it("is before_orders for a link whose blocker was cancelled before orders began, and held after", async () => {
    const [a, b] = [await planned("Write"), await planned("Send")];
    await link(a, b);
    const since = (await import("../schema.js")).ordersSince(db);
    db.prepare("UPDATE work_items SET status = 'cancelled', closed_at = ? WHERE id = ?").run(new Date(Date.parse(since) - 1).toISOString(), a);
    expect(state(b)).toBe("before_orders");
    expect(ordersFor(b)).toEqual([]);
    db.prepare("UPDATE work_items SET closed_at = ? WHERE id = ?").run(since, a);
    expect(state(b)).toBe("held");
    expect(ordersFor(b)).toEqual([{ later: b, earlier: a, members: [], must: true, hold: true }]);
  });

  it("is not_planned for a link to a Todo that takes no part in the calendar (FR-038)", async () => {
    const cases = {
      scheduled: await planned("Scheduled"),
      fixed: await todo("Fixed"),
      byHand: await todo("By hand"),
      ordered: await todo("Ordered"),
      none: await todo("None"),
      over: await todo("Over"),
    };
    await expectStatus(write(cases.fixed, undefined, { fixedStart: at(MONDAY, "14:00"), fixedDurationMin: 60 }), 200);
    await block(cases.byHand);
    await block(cases.over, LAST_MONTH);
    await order(cases.ordered, await todo("Else"));
    const blocker = await todo("Blocker");
    for (const id of Object.values(cases)) await link(blocker, id);
    const world = states.orderWorld(db, Date.now());
    const found = Object.fromEntries(Object.entries(cases).map(([name, id]) =>
      [name, world.stateOf(world.edges.find((edge) => edge.later === id && edge.kind === "blocked_by")!)]));
    expect(found).toEqual({ scheduled: "counts", fixed: "counts", byHand: "counts", ordered: "counts", none: "not_planned", over: "not_planned" });
  });

  it("does not hold a link's later Todo whose only block has ended (FR-038)", async () => {
    const [a, b] = [await planned("Write"), await todo("Send")];
    await block(b, LAST_MONTH);
    await link(a, b);
    db.prepare("UPDATE work_items SET status = 'cancelled', closed_at = ? WHERE id = ?").run(new Date().toISOString(), a);
    expect(state(b)).toBe("not_planned");
    expect(ordersFor(b)).toEqual([]);
    expect((await scheduleOf(b)).orders).toMatchObject({ held: false, after: [{ state: "not_planned" }] });
  });

  /** It is how the placer tells that the earlier one was missed. */
  it("still counts a block that has ended as the earlier one's own work", async () => {
    const a = await todo("Write");
    const sub = await planned("Draft", {}, { parentId: a });
    const b = await planned("Send");
    await block(a, LAST_MONTH);
    await order(b, a);
    expect(ordersFor(b)[0]!.members).toEqual([a, sub]);
  });

  it("is loop for the newer of two that close one", async () => {
    const [a, b] = [await planned("Write"), await planned("Send")];
    await order(b, a);
    await link(b, a);
    expect([state(b), state(a)]).toEqual(["counts", "loop"]);
    expect(ordersFor(a)).toEqual([]);
  });
});

describe("the facts of an earlier Todo", () => {
  it("name it, its setting and its due date", async () => {
    const [a, b] = [await planned("Write"), await planned("Send")];
    await order(b, a);
    expect(ordersFor(b)).toEqual([{ later: b, earlier: a, members: [a], must: false }]);
    due(a, at("2027-01-08", "12:00"));
    await write(b, [{ do: "set", earlier: a, kind: "must_after" }]);
    expect(ordersFor(b)).toEqual([{ later: b, earlier: a, members: [a], must: true, due: { at: at("2027-01-08", "12:00") } }]);
  });

  it("count its open sub-Todos' work as its own, and leave it out where only they have work", async () => {
    const [a, b] = [await todo("Trip"), await planned("Send")];
    const sub = await planned("Book", {}, { parentId: a });
    const shut = await planned("Pay", {}, { parentId: a });
    await close(shut, "done");
    await order(b, a);
    expect(ordersFor(b)[0]!.members).toEqual([sub]);
    await expectStatus(write(a, undefined, { estimateMin: 30 }), 200);
    expect(ordersFor(b)[0]!.members).toEqual([a, sub].sort((x, y) => (x === a ? -1 : y === a ? 1 : 0)));
  });

  it("are partial where some of the work is on another calendar, and name a sub-Todo with no plan", async () => {
    const [a, b] = [await planned("Trip"), await planned("Send")];
    const bare = await todo("Think", { parentId: a });
    const away = await planned("Book", { owner: ana }, { parentId: a });
    await order(b, a);
    expect(ordersFor(b)[0]).toMatchObject({ members: [a, bare], partial: true });
    expect(ordersFor(b)[0]!.members).not.toContain(away);
  });

  it("have no members for one on another person's calendar, and keep its due date", async () => {
    const [a, b] = [await planned("Write", { owner: ana }), await planned("Send")];
    due(a, at("2027-01-08", "12:00"));
    await order(b, a);
    expect(ordersFor(b)).toEqual([{ later: b, earlier: a, members: [], must: false, partial: true, due: { at: at("2027-01-08", "12:00") } }]);
    // Ana's own calendar holds nothing of the operator's later one.
    expect(calendarOrders(undefined, ana).orders).toEqual([]);
  });

  it("are hold or nothing, with no date, for one the calendar's owner may not read", async () => {
    const [a, b] = [await planned("Write", {}, { department: "home" }), await planned("Send")];
    due(a, at("2027-01-08", "12:00"));
    await order(b, a);
    makePrivate(db, "home", { personalOwner: ana });
    expect(ordersFor(b)).toEqual([]);
    db.prepare("UPDATE calendar_orders SET kind = 'must_after'").run();
    expect(ordersFor(b)).toEqual([{ later: b, earlier: a, members: [], must: true, hold: true }]);
  });

  it("count @operator and the operator's own account as one calendar", async () => {
    const { readOperatorAccount } = await import("../../todo-schedule.js");
    const [a, b] = [await planned("Write", { owner: ana }), await planned("Send")];
    await order(b, a);
    expect(ordersFor(b)[0]!.members).toEqual([]);
    readOperatorAccount((slot) => slot === ana);
    try {
      expect(ordersFor(b)[0]!.members).toEqual([a]);
    } finally {
      readOperatorAccount(() => false);
    }
  });

  it("apply a repeat's order on a Todo to each of its days", async () => {
    const a = await planned("Write");
    const run = await repeat("Run", { leadMin: 1440 });
    await repeatOrder(run.id, a, "must_after");
    const days = run.occurrences.map((one: { todoId: string }) => one.todoId);
    expect(calendarOrders([{ id: "preview:later", seriesId: run.id, date: "2027-01-06" }]).orders).toEqual(
      [...days, "preview:later"].map((later) => ({ later, earlier: a, members: [a], must: true })));
    db.prepare("UPDATE work_items SET status = 'cancelled', closed_at = ? WHERE id = ?").run(new Date().toISOString(), a);
    expect(calendarOrders().orders).toEqual(days.map((later: string) => ({ later, earlier: a, members: [], must: true, hold: true })));
  });
});

describe("a link and a setting between the same two", () => {
  it.each(["after", "must_after"] as const)("make one entry with %s, which the link makes must, and one still when either is set aside", async (kind) => {
    const [a, b] = [await planned("Write"), await planned("Send")];
    await link(a, b);
    await order(b, a, kind);
    const entry = (must: boolean) => ({ later: b, earlier: a, members: [a], must });
    expect(ordersFor(b)).toEqual([entry(true)]);
    await write(b, [{ do: "set_aside", order: `link:${a}` }]);
    expect(ordersFor(b)).toEqual([entry(kind === "must_after")]);
    await write(b, [{ do: "count", order: `link:${a}` }]);
    const [setting] = (await scheduleOf(b)).orders.after.filter((one: { kind: string }) => one.kind === kind);
    await write(b, [{ do: "set_aside", order: setting.id }]);
    expect(ordersFor(b)).toEqual([entry(true)]);
  });

  it("hold the later one when either does", async () => {
    const [a, b] = [await planned("Write"), await planned("Send")];
    await order(b, a);
    await link(a, b);
    db.prepare("UPDATE work_items SET status = 'cancelled', closed_at = ? WHERE id = ?").run(new Date().toISOString(), a);
    expect(ordersFor(b)).toEqual([{ later: b, earlier: a, members: [], must: true, hold: true }]);
  });

  /** A missed pair gives no time only where the pair itself must: a link asks less of a missed one. */
  it.each([["after", undefined], ["must_after", true]] as const)("between two days of two repeats under %s is a pair only where the setting must", async (kind, pair) => {
    const [walk, run] = [await repeat("Walk", { leadMin: 0 }), await repeat("Run", { leadMin: 0 })];
    await repeatOrder(run.id, walk.id, kind);
    const [first, second] = [walk.occurrences[0].todoId as string, run.occurrences[0].todoId as string];
    await link(first, second);
    expect(ordersFor(second)).toEqual([{ later: second, earlier: first, members: [first], must: true, due: { date: MONDAY }, ...(pair ? { pair } : {}) }]);
  });
});

describe("a pair of two repeats", () => {
  async function pair(kind: "after" | "must_after" = "after", extra: Record<string, unknown> = {}) {
    const [walk, run] = [await repeat("Walk", { leadMin: 0, ...extra }), await repeat("Run", { leadMin: 0 })];
    await repeatOrder(run.id, walk.id, kind);
    return { walk, run, first: walk.occurrences[0].todoId as string, second: run.occurrences[0].todoId as string };
  }
  const lastDay = { date: MONDAY };

  it("is the later day after the earlier day's Todo", async () => {
    const { first, second } = await pair("must_after");
    expect(ordersFor(second)).toEqual([{ later: second, earlier: first, members: [first], must: true, pair: true, due: lastDay }]);
  });

  it("is left out under Comes after once the earlier one had its turn, and not under Must come after", async () => {
    const { run, first, second } = await pair();
    await block(first, MONDAY, "09:00");
    expect(ordersFor(second)).toHaveLength(1);
    vi.setSystemTime(new Date(at(MONDAY, "10:00")));
    expect(ordersFor(second)).toEqual([]);
    // The block is let go once its work is placed again, so what was written down is what says it had its turn.
    db.prepare("DELETE FROM calendar_work_blocks").run();
    expect(ordersFor(second)).toHaveLength(1);
    db.prepare("INSERT INTO calendar_turns (todo_id, ended_at) VALUES (?, ?)").run(first, at(MONDAY, "10:00"));
    expect(ordersFor(second)).toEqual([]);
    await repeatOrder(run.id, (await scheduleOf(first)).seriesId, "must_after");
    expect(ordersFor(second)).toHaveLength(1);
  });

  it("gives nothing for a done earlier Todo, and drops the coming day that must come after a cancelled one", async () => {
    const { run, first, second } = await pair("must_after");
    await close(first, "done");
    expect(ordersFor(second)).toEqual([]);
    db.prepare("UPDATE work_items SET status = 'cancelled' WHERE id = ?").run(first);
    expect(ordersFor(second)).toEqual([]);
    db.prepare("DELETE FROM calendar_occurrences WHERE todo_id = ?").run(second);
    expect(calendarOrders([{ id: "preview:run", seriesId: run.id, date: MONDAY }])).toEqual({ orders: [], dropped: ["preview:run"] });
  });

  it("names the coming day the caller plans for the earlier repeat", async () => {
    const { walk, run } = await pair();
    const coming = [{ id: "preview:walk", seriesId: walk.id, date: "2027-01-05" }, { id: "preview:run", seriesId: run.id, date: "2027-01-05" }];
    expect(ordersFor("preview:run", coming)).toEqual(
      [{ later: "preview:run", earlier: "preview:walk", members: ["preview:walk"], must: false, pair: true, due: { date: "2027-01-05" } }]);
  });

  it("has the end of the time reserved for a fixed-time earlier day, and the start of a fixed-time later one", async () => {
    const { walk, run } = await pair();
    const span = (time: string) => ({ start: at("2027-01-05", `${time}:00`), end: at("2027-01-05", `${time}:30`) });
    const coming = [{ id: "preview:walk", seriesId: walk.id, date: "2027-01-05", ...span("09") }, { id: "preview:run", seriesId: run.id, date: "2027-01-05", ...span("12") }];
    expect(ordersFor("preview:run", coming)).toEqual([{
      later: "preview:run", earlier: "preview:walk", members: [], must: false, pair: true, due: { date: "2027-01-05" },
      plannedUntil: span("09").end, laterStart: span("12").start,
    }]);
  });

  /** A matched day that still has no Todo, and no preview, is open with no time, due at the end of its period. */
  const openDay = (later: string, earlier: string, date: string): PlacerOrder =>
    ({ later, earlier, members: [], must: false, pair: true, partial: true, due: { date } });

  it("counts a day its must-do stack has no room for as open with no time", async () => {
    const { walk, run } = await pair("after", { stackLimit: 1 });
    expect(ordersFor("preview:run", [{ id: "preview:run", seriesId: run.id, date: "2027-01-05" }])).toEqual([openDay("preview:run", walk.id, "2027-01-05")]);
  });

  it("does the same for an earlier repeat on another person's calendar", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    const { walk, run } = await pair();
    const { updateOwnerSettings } = await import("../../store.js");
    // An owner account that is not the operator plans on its own calendar, and reads the operator's.
    const { createUser } = await import("../../../accounts/users.js");
    const boss = `user:${createUser(db, { email: `boss-${Math.random()}@example.test`, displayName: "Boss", passwordHash: null, createdBy: "@operator", instanceRole: "owner" }).id}`;
    updateOwnerSettings(db, boss, { enabled: true }, context.getConfig());
    db.prepare("UPDATE calendar_series SET owner = ? WHERE id = ?").run(boss, run.id);
    db.prepare("UPDATE todo_schedule SET owner = ? WHERE series_id = ?").run(boss, run.id);
    const [day] = calendarOrders(undefined, boss).orders;
    expect(day).toMatchObject({ pair: true, members: [], partial: true });
    expect(day!.later).toBe(run.occurrences[0].todoId);
    expect(walk.owner).toBe("@operator");
  });

  it("does the same for a day that has not begun where its owner is", async () => {
    const { walk, run } = await pair();
    const tomorrow = "2027-01-05";
    db.prepare("INSERT INTO calendar_occurrences (series_id, period_start, todo_id, due_at, kind) VALUES (?, ?, ?, ?, 'must_do')")
      .run(run.id, tomorrow, await planned("Early"), at("2027-01-06", "00:00"));
    const early = db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = ?").pluck().get(run.id, tomorrow) as string;
    expect(ordersFor(early)).toEqual([openDay(early, walk.id, tomorrow)]);
  });
});

describe("a company with no order and no link", () => {
  it("is given no order at all", async () => {
    await planned("Write");
    await repeat("Walk");
    expect(calendarOrders()).toEqual({ orders: [], dropped: [] });
    expect(afters(await scheduleOf(await todo("Send")))).toEqual([]);
  });
});
