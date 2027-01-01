/**
 * A later repeat's Todo has its matched earlier day made first (specs/024-calendar-order, T022 and research R4), and such a day
 * does not count towards a must-do's stack before its own time to be made.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, call, expectStatus, MONDAY, readCalendar, startCalendar, stopCalendar } from "./placement-harness.js";
import { clean, close, patchRepeat, repeat, repeatOrder, quiet } from "../orders/__tests__/harness.js";

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let harness: Harness;
let db: DatabaseType;
let series: typeof import("../series.js");

beforeAll(async () => {
  harness = await startCalendar();
  db = harness.db;
  quiet(harness.repair);
  series = await import("../series.js");
});

afterAll(stopCalendar);
beforeEach(() => clean(db));

const now = (day: string, time = "08:00") => vi.setSystemTime(new Date(at(day, time)));
const sweep = () => series.sweepSeries(db, harness.context.getConfig(), Date.now());

/** `05` for each day the repeat has a Todo for. */
const days = (id: string): string[] =>
  (db.prepare("SELECT period_start FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start").pluck().all(id) as string[])
    .map((date) => date.slice(8));

const early = (id: string): string[] =>
  (db.prepare(`SELECT o.period_start FROM calendar_occurrences o JOIN calendar_made_early e ON e.todo_id = o.todo_id WHERE o.series_id = ? ORDER BY 1`)
    .pluck().all(id) as string[]).map((date) => date.slice(8));

const todoOn = (id: string, date: string): string | undefined =>
  db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = ?").pluck().get(id, date) as string | undefined;

const daily = (title: string, extra: Record<string, unknown> = {}) => repeat(title, { template: { title, estimateMin: 30 }, ...extra });
const mondays = (title: string, extra: Record<string, unknown> = {}) =>
  daily(title, { rule: { freq: "weekly", interval: 1, days: ["mon"] }, ...extra });

const TWO_WEEKS = 14 * 24 * 60;

const done = async (seriesId: string, date: string) => {
  await close(todoOn(seriesId, date)!, "done");
  sweep();
};

const viewOf = async (id: string) => (await expectStatus(call("GET", "/api/calendar/series"), 200)).series.find((one: { id: string }) => one.id === id);

const previewDays = async (id: string): Promise<string[]> =>
  ((await readCalendar(MONDAY, "2027-01-17")).previews as Array<{ seriesId: string; date: string }>)
    .filter((one) => one.seriesId === id).map((one) => one.date.slice(8));

describe("the matched earlier day", () => {
  it("is made with the later Todo, however long the later one's lead is", async () => {
    const warm = await daily("Warm-up");
    const practice = await daily("Practice", { leadMin: 3 * 24 * 60 });
    expect(days(warm.id)).toEqual(["04"]);
    await repeatOrder(practice.id, warm.id);
    expect(days(practice.id)).toEqual(["04", "05", "06", "07"]);
    expect(days(warm.id)).toEqual(["04", "05", "06", "07"]);
    expect(early(warm.id)).toEqual(["05", "06", "07"]);
    const madeFor = db.prepare("SELECT made_for FROM calendar_made_early WHERE todo_id = ?").pluck().get(todoOn(warm.id, "2027-01-06")!);
    expect(madeFor).toBe(todoOn(practice.id, "2027-01-06"));
  });

  it("is made up a chain, and by the sweep that makes the later Todo", async () => {
    const first = await daily("Stretch");
    const second = await daily("Warm-up");
    const third = await daily("Practice", { leadMin: 2 * 24 * 60 });
    await repeatOrder(second.id, first.id);
    await repeatOrder(third.id, second.id);
    expect(days(first.id)).toEqual(["04", "05", "06"]);
    expect(days(second.id)).toEqual(["04", "05", "06"]);
    now("2027-01-05");
    sweep();
    expect(days(first.id)).toEqual(["04", "05", "06", "07"]);
    expect(days(second.id)).toEqual(["04", "05", "06", "07"]);
  });

  it("is only the matched day: a weekly later one two weeks ahead makes no days between", async () => {
    const warm = await daily("Warm-up", { stackLimit: 3 });
    await close(todoOn(warm.id, MONDAY)!, "done");
    const practice = await mondays("Practice", { leadMin: TWO_WEEKS });
    await repeatOrder(practice.id, warm.id);
    expect(days(practice.id)).toEqual(["04", "11", "18"]);
    expect(days(warm.id)).toEqual(["04", "11", "18"]);
  });

  it.each([1, 2, 5])("leaves a must-do's stack of %i making every nearer day, in the sweep and in the previews", async (stackLimit) => {
    /** The days made before their time left out, over two weeks in which each day is done on its day but Tuesday's and Wednesday's. */
    const played = async (ordered: boolean) => {
      clean(db);
      const warm = await daily("Warm-up", { stackLimit });
      await done(warm.id, MONDAY);
      const practice = await mondays("Practice", { leadMin: TWO_WEEKS });
      if (ordered) await repeatOrder(practice.id, warm.id);
      const seen: string[] = [];
      for (let i = 0; i < 8; i++) {
        const date = `2027-01-${String(5 + i).padStart(2, "0")}`;
        now(date);
        sweep();
        const open = db.prepare("SELECT period_start FROM calendar_occurrences WHERE series_id = ? AND closed_at IS NULL AND period_start <= ? ORDER BY 1")
          .pluck().all(warm.id, date) as string[];
        const shown = await previewDays(warm.id);
        const made = new Set(days(warm.id));
        seen.push(`${date}: open ${open.map((day) => day.slice(8))} then ${[...new Set([...shown, ...made])].filter((day) => Number(day) > 4 + i + 1).sort()}`);
        if (todoOn(warm.id, date) && i > 1) await done(warm.id, date);
      }
      return { seen, early: early(warm.id), practice, warm };
    };
    const plain = await played(false);
    const ordered = await played(true);
    expect(ordered.early.length).toBeGreaterThan(0);
    // What is open on each day is the same: the days made early take no nearer day's place.
    // Both halves of each line, what is open and what is shown or made beyond it, less the days that were made early.
    const nearer = (lines: string[]) => lines.map((line) => line
      .split(/: open | then /).map((part, i) => (i === 0 ? part : part.split(",").filter((day) => !ordered.early.includes(day)).join(","))).join(" | "));
    expect(nearer(ordered.seen)).toEqual(nearer(plain.seen));
  });

  it("keeps leaving the stack alone once the order is removed, or the later repeat deleted", async () => {
    for (const removed of ["order", "repeat"] as const) {
      clean(db);
      now(MONDAY);
      const warm = await daily("Warm-up", { stackLimit: 1 });
      await done(warm.id, MONDAY);
      const practice = await mondays("Practice", { leadMin: TWO_WEEKS });
      await repeatOrder(practice.id, warm.id);
      expect(early(warm.id)).toContain("11");
      if (removed === "order") {
        const [order] = (await viewOf(practice.id)).orders.after;
        await expectStatus(patchRepeat(practice.id, { orders: [{ do: "remove", order: order.id }] }), 200);
      } else {
        await expectStatus(call("DELETE", `/api/calendar/series/${practice.id}`, {}), 200);
      }
      now("2027-01-05");
      sweep();
      expect(days(warm.id)).toContain("05");
    }
  });

  it("leaves the count of a repeat with no order, and its full stack, as they are", async () => {
    const warm = await daily("Warm-up", { stackLimit: 1 });
    now("2027-01-05");
    sweep();
    expect(await viewOf(warm.id)).toMatchObject({ openCount: 1, atRisk: { kind: "stack_full", open: 1, limit: 1 } });
  });

  it("is not made where the stack is full, and counts as open with no time", async () => {
    const warm = await daily("Warm-up", { stackLimit: 1 });
    const practice = await mondays("Practice", { leadMin: TWO_WEEKS });
    await repeatOrder(practice.id, warm.id);
    expect(days(practice.id)).toEqual(["04", "11", "18"]);
    expect(days(warm.id)).toEqual(["04"]);
  });

  it("is not made on another person's calendar", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const ana = `user:${createUser(db, { email: `ana${Date.now()}@example.test`, displayName: "Ana", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id}`;
    const { updateOwnerSettings } = await import("../store.js");
    updateOwnerSettings(db, ana, { enabled: true }, harness.context.getConfig());
    const warm = await daily("Warm-up");
    const practice = await daily("Practice", { leadMin: 2 * 24 * 60 });
    // Nobody may order across two people's calendars by hand here, so the row is written as one already there.
    db.prepare("UPDATE calendar_series SET owner = ? WHERE id = ?").run(ana, warm.id);
    const { insertOrder } = await import("../orders/rows.js");
    insertOrder(db, { later: practice.id, earlier: warm.id, kind: "after" }, { by: "@operator", at: new Date().toISOString() });
    sweep();
    expect(days(practice.id)).toEqual(["04", "05", "06"]);
    expect(days(warm.id)).toEqual(["04"]);
    expect(early(warm.id)).toEqual([]);
  });

  it("is no match from a paused earlier repeat", async () => {
    const warm = await daily("Warm-up");
    await expectStatus(patchRepeat(warm.id, { paused: true }), 200);
    const practice = await daily("Practice", { leadMin: 2 * 24 * 60 });
    await repeatOrder(practice.id, warm.id);
    expect(days(warm.id)).toEqual(["04"]);
  });
});
