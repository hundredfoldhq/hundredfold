/**
 * The calendar keeps the orders between repeats and Todos (specs/024-calendar-order, T020 and T021): in the snapshots, and in
 * where the days to come are planned, before and after each day's Todos are made.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, blocksOf, call, expectStatus, MONDAY, planned, readCalendar, settle, spans, startCalendar, stopCalendar, type Block,
} from "./placement-harness.js";
import { clean, order, repeat, repeatOrder, quiet } from "../orders/__tests__/harness.js";
import type { PlaceMode } from "../placer/types.js";

const OWNER = "@operator";
const DAYS = Array.from({ length: 13 }, (_, i) => `2027-01-${String(5 + i).padStart(2, "0")}`);

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let harness: Harness;
let db: DatabaseType;
let lib: {
  apply: typeof import("../apply.js");
  snapshot: typeof import("../snapshot.js");
  series: typeof import("../series.js");
  fingerprint: typeof import("../runs/fingerprint.js");
};

beforeAll(async () => {
  harness = await startCalendar();
  db = harness.db;
  // Repairs run only when a test asks for one, so that what each step leaves is the step's own.
  quiet(harness.repair);
  lib = {
    apply: await import("../apply.js"),
    snapshot: await import("../snapshot.js"),
    series: await import("../series.js"),
    fingerprint: await import("../runs/fingerprint.js"),
  };
});

afterAll(stopCalendar);
beforeEach(() => {
  clean(db);
  // Every day has hours, so that each day of a repeat has a time.
  db.prepare(`UPDATE calendar_owners SET default_schedule_id = (SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Any time') WHERE owner = ?`).run(OWNER, OWNER);
});

const config = () => harness.context.getConfig();

/** The sweep and then a repair, as the service runs them. */
function run(mode: PlaceMode = "repair") {
  lib.series.sweepSeries(db, config(), Date.now());
  return lib.apply.repairCalendar(db, OWNER, { config: config(), now: Date.now(), mode })!;
}

const daily = (title: string, time: string, extra: Record<string, unknown> = {}) =>
  repeat(title, { kind: "skippable", template: { title, estimateMin: 30, preferredTime: time }, ...extra });

interface Span { start: string; end: string }

/** The time each day of a repeat has: its Todo's blocks, or where it is shown before it has one. */
async function byDay(seriesId: string): Promise<Map<string, Span>> {
  const view = await readCalendar(MONDAY, "2027-01-17");
  const made = new Map(db.prepare("SELECT todo_id, period_start FROM calendar_occurrences WHERE series_id = ?").raw().all(seriesId) as Array<[string, string]>);
  const found = new Map<string, Span>();
  for (const block of view.blocks as Block[]) {
    const date = made.get(block.todoId);
    if (date) found.set(date, block);
  }
  for (const preview of view.previews as Array<{ seriesId: string; date: string; start: string | null; end: string | null }>) {
    if (preview.seriesId === seriesId && preview.start && !found.has(preview.date)) found.set(preview.date, { start: preview.start, end: preview.end! });
  }
  return found;
}

/** Each day on which the later one starts before the earlier one ends. */
async function tooSoon(later: string, earlier: string): Promise<string[]> {
  const [after, before] = [await byDay(later), await byDay(earlier)];
  return [...after].flatMap(([date, span]) => {
    const ahead = before.get(date);
    return ahead && span.start < ahead.end ? [`${date} ${span.start} before ${ahead.end}`] : [];
  });
}

const timeOf = async (seriesId: string, date: string): Promise<string | undefined> => (await byDay(seriesId)).get(date)?.start.slice(11, 16);

const busyUntil = (date: string, from: string, to: string) =>
  expectStatus(call("POST", "/api/calendar/busy", { kind: "event", title: "Visit", start: at(date, from), end: at(date, to) }), 201);

const todoOn = (seriesId: string, date: string): string =>
  db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = ?").pluck().get(seriesId, date) as string;

describe("the snapshot", () => {
  it("says nothing of orders where there are none, and no period end", async () => {
    await daily("Warm-up", "09:00");
    const { snapshot } = lib.snapshot.buildPlanningSnapshot(db, OWNER, config(), Date.now(), "repair");
    expect(snapshot.orders).toBeUndefined();
    expect(snapshot.standing).toBeUndefined();
    expect(snapshot.todos.map((item) => item.periodEnd)).toEqual(snapshot.todos.map(() => undefined));
  });

  it("has the orders, and the end of each made Todo's period", async () => {
    const warm = await daily("Warm-up", "09:00");
    const practice = await daily("Practice", "12:00");
    await repeatOrder(practice.id, warm.id);
    run();
    const { snapshot } = lib.snapshot.buildSnapshot(db, OWNER, config(), undefined, Date.now());
    const later = todoOn(practice.id, MONDAY);
    expect(snapshot.orders?.filter((one) => one.later === later)).toEqual([
      expect.objectContaining({ earlier: todoOn(warm.id, MONDAY), members: [todoOn(warm.id, MONDAY)], pair: true, must: false }),
    ]);
    expect(snapshot.todos.find((item) => item.id === later)?.periodEnd).toBe(at("2027-01-05", "00:00"));
  });

  it("changes a run's fingerprint only when there is an order, and not as the days to come slide on", async () => {
    const first = await planned("Write", { estimateMin: 30 }, { department: "platform" });
    const second = await planned("Send", { estimateMin: 30 }, { department: "platform" });
    const fixed = await repeat("Call", { fixedTime: "15:00", template: { title: "Call", estimateMin: 30 } });
    run();
    const of = () => lib.fingerprint.fingerprintOf(db, OWNER, config()).fingerprint;
    const before = of();
    await order(second, first);
    expect(of()).not.toBe(before);
    const walk = await repeat("Walk", { fixedTime: "16:00", template: { title: "Walk", estimateMin: 30 } });
    run();
    await repeatOrder(walk.id, fixed.id);
    run();
    // The days to come slide on with the date, and their orders with them: neither is part of what a run plans from.
    const settled = of();
    const { snapshot } = lib.snapshot.buildSnapshot(db, OWNER, config(), undefined, Date.now());
    expect(snapshot.orders?.some((one) => one.later.startsWith("preview:"))).toBe(true);
    db.prepare("DELETE FROM calendar_orders WHERE later_id = ?").run(walk.id);
    expect(of()).not.toBe(settled);
  });

  it("keeps a run's fingerprint as the date moves the days to come, and their orders, on", async () => {
    // A stack this deep leaves the horizon to say which days are to come, so that they move on with the date.
    const deep = (title: string, fixedTime: string) => repeat(title, { fixedTime, stackLimit: 40 });
    const [first, second] = [await deep("Call", "15:00"), await deep("Walk", "16:00")];
    await repeatOrder(second.id, first.id);
    run();
    // With no blocks, only the days to come differ from one day to the next.
    db.prepare("DELETE FROM calendar_work_blocks").run();
    const of = () => lib.fingerprint.fingerprintOf(db, OWNER, config()).fingerprint;
    const before = of();
    const days = () => lib.snapshot.buildSnapshot(db, OWNER, config()).snapshot.orders!.map((one) => one.later).sort().join();
    const monday = days();
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    // The orders the snapshot holds are other ones now, and the fingerprint is the same.
    expect(days()).not.toBe(monday);
    expect(of()).toBe(before);
  });
});

describe("a day that must come after one that was skipped", () => {
  const made = (seriesId: string, date: string) =>
    db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = ?").pluck().get(seriesId, date) as string;
  const shownOn = async (seriesId: string, from: string, to = from) =>
    ((await readCalendar(from, to)).previews as Array<{ seriesId: string; date: string }>)
      .filter((one) => one.seriesId === seriesId).map((one) => one.date);
  const skip = (todoId: string) => expectStatus(call("POST", `/api/work-items/${todoId}/status`, { status: "cancelled" }), 200);
  const early = { leadMin: 2 * 24 * 60 };

  it("is not shown for any range, though the day that takes it with it is before the range", async () => {
    const weekly = (title: string, startsOn: string, extra: Record<string, unknown> = {}) =>
      repeat(title, { rule: { freq: "weekly", interval: 1 }, startsOn, ...extra });
    const first = await weekly("First", "2027-01-05", early);
    const second = await weekly("Second", "2027-01-06");
    const third = await weekly("Third", "2027-01-07");
    await repeatOrder(second.id, first.id, "must_after");
    await repeatOrder(third.id, second.id, "must_after");
    run();
    expect(await shownOn(third.id, "2027-01-07")).toEqual(["2027-01-07"]);
    await skip(made(first.id, "2027-01-05"));
    run();
    expect(await shownOn(third.id, "2027-01-04", "2027-01-10")).toEqual([]);
    expect(await shownOn(third.id, "2027-01-07")).toEqual([]);
  });

  it("reserves no time at its fixed time, though the day between has none", async () => {
    const first = await repeat("First", early);
    const second = await repeat("Second");
    const third = await repeat("Third", { fixedTime: "15:00" });
    await repeatOrder(second.id, first.id, "must_after");
    await repeatOrder(third.id, second.id, "must_after");
    run();
    const reserved = () => (lib.snapshot.buildSnapshot(db, OWNER, config(), undefined, Date.now()).snapshot.reserved ?? [])
      .map((one) => one.start).filter((start) => start.startsWith("2027-01-05"));
    expect(reserved()).toContain(at("2027-01-05", "15:00"));
    await skip(made(first.id, "2027-01-05"));
    run();
    expect(reserved()).not.toContain(at("2027-01-05", "15:00"));
    expect(await shownOn(third.id, "2027-01-05")).toEqual([]);
  });
});

describe("an earlier Todo that the days to come wait for", () => {
  it("is judged against its deadline by a plan of its own, not by the slot the days were planned behind", async () => {
    db.prepare(`UPDATE calendar_owners SET default_schedule_id = (SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Work hours') WHERE owner = ?`).run(OWNER, OWNER);
    for (const title of ["One", "Two", "Three"]) await planned(title, { estimateMin: 480 }, { department: "platform", priority: 0 });
    // Planned first, so that a repair, which keeps their blocks, has only later time for what comes next.
    run();
    const report = await planned("Report", { estimateMin: 60 }, { department: "platform", priority: 3, dueAt: at("2027-01-06", "17:00") });
    const walk = await daily("Walk", "09:00");
    await repeatOrder(walk.id, report, "must_after");
    const state = () => db.prepare("SELECT state FROM calendar_deadline_states WHERE todo_id = ?").pluck().get(report);
    run();
    const first = state();
    run();
    expect([first, state()]).toEqual(["on_track", "on_track"]);
  });
});

describe("one repeat after another", () => {
  async function pair(extra: Record<string, unknown> = {}) {
    const warm = await daily("Warm-up", "09:00");
    const practice = await daily("Practice", "12:00", extra);
    await repeatOrder(practice.id, warm.id);
    run();
    return { warm, practice };
  }

  it("keeps the later one after the earlier one on every day, made or to come", async () => {
    const { warm, practice } = await pair();
    expect(await tooSoon(practice.id, warm.id)).toEqual([]);
    expect((await byDay(practice.id)).size).toBeGreaterThanOrEqual(13);
    // Step 2: a morning that is taken. The day is still to come.
    await busyUntil("2027-01-06", "07:00", "11:50");
    run();
    expect(await timeOf(warm.id, "2027-01-06")).toBe("12:00");
    expect(await timeOf(practice.id, "2027-01-06")).toBe("12:30");
    expect(await tooSoon(practice.id, warm.id)).toEqual([]);
    // The same once that day's Todos are made.
    vi.setSystemTime(new Date(at("2027-01-05", "13:00")));
    run();
    expect(todoOn(practice.id, "2027-01-06")).toBeTruthy();
    expect(await timeOf(warm.id, "2027-01-06")).toBe("12:00");
    expect(await timeOf(practice.id, "2027-01-06")).toBe("12:30");
    expect(await tooSoon(practice.id, warm.id)).toEqual([]);
  });

  it("lets the later one go back when the day's earlier one is skipped", async () => {
    const { warm, practice } = await pair();
    await busyUntil("2027-01-05", "07:00", "11:50");
    vi.setSystemTime(new Date(at(MONDAY, "13:00")));
    run();
    expect(await timeOf(practice.id, "2027-01-05")).toBe("12:30");
    const skipped = todoOn(warm.id, "2027-01-05");
    await expectStatus(call("POST", `/api/calendar/occurrences/${skipped}/skip`, {}), 200);
    run();
    expect(await timeOf(practice.id, "2027-01-05")).toBe("12:00");
    await expectStatus(call("POST", `/api/work-items/${skipped}/status`, { status: "backlog" }), 200);
    await settle();
    run();
    expect(await tooSoon(practice.id, warm.id)).toEqual([]);
    expect(await timeOf(practice.id, "2027-01-05")).not.toBe("12:00");
  });

  it("leaves a day with no earlier one as if there were no order", async () => {
    const warm = await daily("Warm-up", "09:00", { rule: { freq: "weekly", interval: 1, days: ["mon", "tue", "wed", "thu", "fri"] } });
    const practice = await daily("Practice", "12:00");
    await repeatOrder(practice.id, warm.id);
    // Each weekday's morning is taken past the later one's time.
    for (const date of ["2027-01-08", "2027-01-09"]) await busyUntil(date, "07:00", "11:50");
    run();
    expect(await timeOf(practice.id, "2027-01-08")).toBe("12:30");
    // Saturday's has no Warm-up to wait for.
    expect(await timeOf(practice.id, "2027-01-09")).toBe("12:00");
  });

  it("keeps the order before a later one at a fixed time, and never moves the fixed one", async () => {
    const warm = await repeat("Warm-up", { kind: "skippable", template: { title: "Warm-up", estimateMin: 30 } });
    const practice = await repeat("Practice", { kind: "skippable", fixedTime: "12:00", template: { title: "Practice", estimateMin: 30 } });
    await repeatOrder(practice.id, warm.id);
    // A morning with room for the earlier one only after the fixed time, and one with room before it.
    await busyUntil("2027-01-06", "07:00", "11:00");
    run();
    for (const date of DAYS.slice(0, 5)) {
      expect(await timeOf(practice.id, date)).toBe("12:00");
      expect((await byDay(warm.id)).get(date)!.end <= at(date, "12:00")).toBe(true);
    }
    expect(await timeOf(warm.id, "2027-01-06")).toBe("11:10");
  });

  it("does not show a day that must come after one that was skipped", async () => {
    const warm = await daily("Warm-up", "09:00");
    const practice = await daily("Practice", "12:00", { leadMin: 0 });
    await repeatOrder(practice.id, warm.id, "must_after");
    vi.setSystemTime(new Date(at(MONDAY, "13:00")));
    run();
    const tuesday = todoOn(warm.id, "2027-01-05");
    expect((await byDay(practice.id)).has("2027-01-05")).toBe(true);
    await expectStatus(call("POST", `/api/calendar/occurrences/${tuesday}/skip`, {}), 200);
    run();
    const view = await readCalendar();
    expect((view.previews as Array<{ seriesId: string; date: string }>).filter((one) => one.seriesId === practice.id && one.date === "2027-01-05")).toEqual([]);
    expect((await byDay(practice.id)).has("2027-01-06")).toBe(true);
  });
});

describe("a repeat that follows one Todo", () => {
  it.each([
    ["one that has a block already", true],
    ["one that has none yet", false],
  ])("is planned behind %s, and a re-plan then a repair changes nothing", async (_, placedFirst) => {
    // More than a day of work, so that days to come would fall before its end.
    const write = await planned("Write", { estimateMin: 1200 }, { department: "platform" });
    if (placedFirst) run();
    const practice = await daily("Practice", "09:00");
    await repeatOrder(practice.id, write);
    run("replan");
    const end = (await blocksOf(write)).map((block) => block.end).sort().at(-1)!;
    expect(end > at("2027-01-05", "09:00")).toBe(true);
    for (const [date, span] of await byDay(practice.id)) expect([date, span.start >= end]).toEqual([date, true]);
    const before = [spans(await blocksOf(write)), [...(await byDay(practice.id))].map(([date, span]) => `${date} ${span.start}`)];
    const again = run();
    expect([again.added, again.moved, again.removed]).toEqual([0, 0, 0]);
    expect([spans(await blocksOf(write)), [...(await byDay(practice.id))].map(([date, span]) => `${date} ${span.start}`)]).toEqual(before);
  });

  it("is where the trial put the earlier one, over calendars with time taken at random, with no day shown before it", async () => {
    let seed = 7;
    const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    for (let round = 0; round < 12; round++) {
      clean(db);
      const others = [];
      for (let i = 0; i < 3; i++) others.push(await planned(`Other ${i}`, { estimateMin: (next(4) + 1) * 30 }, { department: "platform", priority: next(4) }));
      const write = await planned("Write", { estimateMin: (next(6) + 1) * 30 }, { department: "platform", priority: next(4) });
      const practice = await daily("Practice", `${String(9 + next(6)).padStart(2, "0")}:00`);
      await repeatOrder(practice.id, write, next(2) ? "after" : "must_after");
      for (let i = 0; i < 3; i++) await busyUntil(MONDAY, `${String(9 + i * 2).padStart(2, "0")}:00`, `${String(9 + i * 2).padStart(2, "0")}:30`);
      const { snapshot } = lib.snapshot.buildPlanningSnapshot(db, OWNER, config(), Date.now(), "replan");
      const trial = (snapshot.standing ?? []).filter((one) => one.todoId === write).map(({ start, end }) => ({ start, end }));
      run("replan");
      const blocks = await blocksOf(write);
      expect(blocks.map(({ start, end }) => ({ start, end }))).toEqual(trial);
      const end = blocks.map((block) => block.end).sort().at(-1)!;
      for (const [date, span] of await byDay(practice.id)) expect([round, date, span.start >= end]).toEqual([round, date, true]);
    }
  });
});
