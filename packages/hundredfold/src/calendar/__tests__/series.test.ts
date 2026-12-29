import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config, context, home } from "../../gateway/__tests__/todo-route-harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, readCalendar, sent, settle, startCalendar, stopCalendar } from "./placement-harness.js";

/**
 * Repeating Todos (FR-040 to FR-048, research R10), on a clock the tests set. The materialiser is asked directly, as
 * the repair service's sweep asks it, so "the gateway restarted" and "two sweeps in a row" are plain calls.
 */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let series: typeof import("../series.js");
let access: typeof import("../series-access.js");
let store: typeof import("../../work-items/store.js");

beforeAll(async () => {
  ({ db } = await startCalendar());
  series = await import("../series.js");
  access = await import("../series-access.js");
  store = await import("../../work-items/store.js");
  await createTodo({ title: "seed", department: "platform" });
});
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
  for (const table of ["calendar_series", "calendar_occurrences"]) db.prepare(`DELETE FROM ${table}`).run();
  db.prepare("UPDATE calendar_owners SET time_zone = 'Europe/London'").run();
  setCalendar(true);
});

/** The gateway's configuration with the calendar on or off, as `calendar.enabled` is switched. */
const setCalendar = (enabled: boolean): void => {
  (context as { getConfig: typeof config }).getConfig = () => ({ ...config(), calendar: { enabled, timeZone: "Europe/London" } });
};

const sweep = (when: string) => {
  vi.setSystemTime(new Date(when));
  return series.sweepSeries(db, context.getConfig(), Date.parse(when));
};

async function make(body: Record<string, unknown> = {}) {
  const reply = await expectStatus(call("POST", "/api/calendar/series", {
    board: "platform", template: { title: "Weekly review", estimateMin: 60 }, rule: { freq: "daily", interval: 1 }, kind: "must_do",
    startsOn: MONDAY, ...body,
  }), 201);
  return reply.series as { id: string; openCount: number; occurrences: Array<{ todoId: string; periodStart: string; dueAt: string; outcome: string | null }> };
}

const rows = (id: string) => db.prepare("SELECT period_start AS period, todo_id AS todoId, due_at AS dueAt, outcome, closed_at AS closedAt FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start").all(id) as
  Array<{ period: string; todoId: string; dueAt: string; outcome: string | null; closedAt: string | null }>;
const statusOf = (todoId: string) => store.getWorkItem(todoId)!.status;
const done = (todoId: string) => db.prepare("UPDATE work_items SET status = 'done', closed_at = ? WHERE id = ?").run(new Date().toISOString(), todoId);

describe("making occurrences", () => {
  it("makes a Todo for the period that has begun, due at its end, linked to its series (FR-041, FR-042)", async () => {
    const created = await make();
    const [first] = rows(created.id);
    expect(first).toMatchObject({ period: MONDAY, dueAt: at("2027-01-05", "00:00"), outcome: null, closedAt: null });
    const todo = store.getWorkItem(first!.todoId)!;
    expect(todo).toMatchObject({ title: "Weekly review", department: "platform", dueAt: at(MONDAY, "00:00"), startAt: at(MONDAY, "00:00") });
    const { workItem } = await expectStatus(call("GET", `/api/work-items/${first!.todoId}`), 200);
    expect(workItem).toMatchObject({ dueDateOnly: true, startDateOnly: true });
    const schedule = await expectStatus(call("GET", `/api/work-items/${todo.id}/schedule`), 200);
    expect(schedule).toMatchObject({ seriesId: created.id, autoSchedule: true, estimateMin: 60, estimateKind: "confirmed", fixedStart: null, owner: "@operator" });
  });

  it("is due on its period's last day, as a whole day, wherever its owner is", async () => {
    const weekly = { freq: "weekly", interval: 1, days: ["mon"] };
    for (const [timeZone, ends] of [["Asia/Tokyo", "15:00"], ["Europe/London", "00:00"], ["America/Los_Angeles", "08:00"]] as const) {
      await expectStatus(call("PATCH", "/api/calendar/settings", { timeZone }), 200);
      vi.setSystemTime(new Date(at(MONDAY, "20:00")));
      const today = timeZone === "Asia/Tokyo" ? "2027-01-05" : MONDAY;
      for (const [rule, lastDay] of [[{ freq: "daily", interval: 1 }, today], [weekly, "2027-01-10"]] as const) {
        const created = await make({ rule, leadMin: 0, ...(rule === weekly ? {} : { startsOn: today }) });
        const row = rows(created.id).at(-1)!;
        // The period's end stays an instant: when it is skipped, stacks and is overdue hang on that.
        const after = new Date(Date.parse(`${lastDay}T00:00:00.000Z`) + 24 * 60 * 60_000).toISOString().slice(0, 10);
        expect(row.dueAt).toBe(timeZone === "Asia/Tokyo" ? at(lastDay, ends) : at(after, ends));
        const { workItem } = await expectStatus(call("GET", `/api/work-items/${row.todoId}`), 200);
        expect(workItem).toMatchObject({ dueAt: at(lastDay, "00:00"), dueDateOnly: true, startAt: at(row.period, "00:00"), startDateOnly: true });
        // The period's end is the date it is made with and no deadline anybody set: it is not listed as one.
        const { deadlines } = await expectStatus(call("GET", "/api/calendar?from=2027-01-04&to=2027-01-11"), 200);
        expect(deadlines.find((one: { todoId: string }) => one.todoId === row.todoId)).toBeUndefined();
      }
    }
    await expectStatus(call("PATCH", "/api/calendar/settings", { timeZone: null }), 200);
  });

  it.each([
    ["Pacific/Auckland", "2027-01-11T11:00:00.000Z"], ["UTC", "2027-01-12T00:00:00.000Z"], ["America/New_York", "2027-01-12T05:00:00.000Z"],
  ])("may be started, and is placed, from the moment its day begins for an owner in %s, and not before", async (zone, begins) => {
    db.prepare("UPDATE calendar_owners SET time_zone = ?").run(zone);
    const { startDateHold } = await import("../../work-items/start-date.js");
    const { todoStart } = await import("../start-instant.js");
    const created = await make({ leadMin: 14 * 24 * 60, startsOn: "2027-01-12" });
    const { todoId } = rows(created.id).find((row) => row.period === "2027-01-12")!;
    const item = store.getWorkItem(todoId)!;
    // Stored as the day, the same in every zone; when that begins is the owner's.
    expect(item.startAt).toBe("2027-01-12T00:00:00.000Z");
    expect(todoStart(db, item)).toEqual({ at: begins, dateOnly: true });
    const held = (when: number) => startDateHold(store.getWorkItem(todoId)!, when) !== undefined;
    expect([held(Date.parse(begins) - 1), held(Date.parse(begins))]).toEqual([true, false]);
    // Every hour may be worked, so nothing but the start keeps it from going earlier.
    const kept = db.prepare("SELECT id, weekly FROM calendar_schedules").all() as Array<{ id: string; weekly: string }>;
    const allWeek = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => [day, [["00:00", "24:00"]]]));
    db.prepare("UPDATE calendar_schedules SET weekly = ?").run(JSON.stringify(allWeek));
    try {
      await settle();
      const [block] = await blocksOf(todoId);
      expect(block!.start).toBe(begins);
    } finally {
      for (const row of kept) db.prepare("UPDATE calendar_schedules SET weekly = @weekly WHERE id = @id").run(row);
    }
  });

  it("is placed by the placer, within its period and not before it (placement is not this module's)", async () => {
    const created = await make({ leadMin: 24 * 60 });
    await settle();
    const todos = rows(created.id).map((row) => row.todoId);
    const placed = (await Promise.all(todos.map((id) => blocksOf(id)))).flat();
    expect(placed.length).toBeGreaterThan(0);
    for (const block of placed) {
      const row = rows(created.id).find((candidate) => candidate.todoId === block.todoId)!;
      expect(block.start >= at(row.period, "00:00")).toBe(true);
      expect(block.end <= row.dueAt).toBe(true);
    }
  });

  it("is on time when a daily one is placed in its own day, and warns nobody (FR-032)", async () => {
    sent.length = 0;
    const auto = rows((await make({ leadMin: 0, template: { title: "Tidy", estimateMin: 30 } })).id)[0]!.todoId;
    const fixed = rows((await make({ leadMin: 0, fixedTime: "11:00", template: { title: "Stretch", estimateMin: 30 } })).id)[0]!.todoId;
    const calendar = await readCalendar();
    await settle();
    // On time for the end of its period, which is no deadline anybody set: neither is listed or marked, and none is at risk.
    expect(calendar.deadlines).toEqual([]);
    expect((calendar.blocks as Array<{ todoId: string; deadlineState: string | null }>).filter((block) => [auto, fixed].includes(block.todoId))).toHaveLength(2);
    expect((calendar.blocks as Array<{ deadlineState: string | null }>).map((block) => block.deadlineState)).toEqual([null, null]);
    expect(calendar.atRisk).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("is a fixed-time Todo at its time of day when the series has one, across a clock change (FR-042, scenario 3)", async () => {
    // 2027-03-28 is the first day of summer time in London: 07:00 is then 06:00 UTC.
    vi.setSystemTime(new Date(at("2027-03-26", "08:00")));
    const created = await make({ startsOn: "2027-03-26", fixedTime: "07:00", leadMin: 3 * 24 * 60 });
    const fixed = await Promise.all(rows(created.id).map(async (row) =>
      [row.period, (await expectStatus(call("GET", `/api/work-items/${row.todoId}/schedule`), 200)).fixedStart]));
    expect(fixed).toEqual([
      ["2027-03-26", at("2027-03-26", "07:00")], ["2027-03-27", at("2027-03-27", "07:00")],
      ["2027-03-28", at("2027-03-28", "06:00")], ["2027-03-29", at("2027-03-29", "06:00")],
    ]);
  });

  it("measures a period in the owner's zone, not UTC, west of it (A8)", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { timeZone: "America/Los_Angeles" }), 200);
    // 03:00 UTC on the 5th is 19:00 on the 4th in Los Angeles: still the 4th's period.
    vi.setSystemTime(new Date(at("2027-01-05", "03:00")));
    const created = await make({ startsOn: "2027-01-04", leadMin: 0 });
    expect(rows(created.id)).toEqual([expect.objectContaining({ period: "2027-01-04", dueAt: at("2027-01-05", "08:00") })]);
    sweep(at("2027-01-05", "07:59"));
    expect(rows(created.id)).toHaveLength(1);
    sweep(at("2027-01-05", "08:00"));
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-05"]);
  });

  it("ends a period at the next one's local midnight over a clock change, not 24 hours on", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { timeZone: "America/Los_Angeles" }), 200);
    // The clocks go forward on 2027-03-14 in Los Angeles: that day is 23 hours long.
    vi.setSystemTime(new Date(at("2027-03-13", "12:00")));
    const created = await make({ startsOn: "2027-03-13", leadMin: 0 });
    sweep(at("2027-03-14", "09:00"));
    const periods = rows(created.id);
    expect(periods.map((row) => [row.period, row.dueAt])).toEqual([
      ["2027-03-13", at("2027-03-14", "08:00")],
      ["2027-03-14", at("2027-03-15", "07:00")],
    ]);
  });

  it("takes its default estimate from the owner's config file, and the series' own when it has one (FR-013)", async () => {
    const config = await import("../runs/config.js");
    config.writeConfigText("@operator", "---\ndefaultEstimateMin: 45\n---\n", home);
    try {
      const withDefault = await make({ template: { title: "Tidy" } });
      const todo = rows(withDefault.id)[0]!.todoId;
      expect(await expectStatus(call("GET", `/api/work-items/${todo}/schedule`), 200)).toMatchObject({ estimateMin: 45, estimateKind: "default" });
    } finally {
      fs.rmSync(config.configFile("@operator", home), { force: true });
    }
  });

  it("can still be paused once the default estimate has grown past its fixed time, but not re-timed (FR-047)", async () => {
    const config = await import("../runs/config.js");
    const created = await make({ fixedTime: "22:30", template: { title: "Wind down" } });
    config.writeConfigText("@operator", "---\ndefaultEstimateMin: 120\n---\n", home);
    try {
      await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { paused: true, stackLimit: 2 }), 200);
      // The web editor sends every field it shows, changed or not.
      const shown = { template: { title: "Wind down", estimateMin: null }, rule: { freq: "daily", interval: 1 }, fixedTime: "22:30", startsOn: MONDAY };
      await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { ...shown, paused: false }), 200);
      expect((await call("PATCH", `/api/calendar/series/${created.id}`, { ...shown, template: { title: "Wind down", estimateMin: 100 } })).status).toBe(400);
      expect((await call("PATCH", `/api/calendar/series/${created.id}`, { fixedTime: "22:45" })).status).toBe(400);
    } finally {
      fs.rmSync(config.configFile("@operator", home), { force: true });
    }
  });

  it("makes nothing twice: two sweeps, a restart and a skipped day leave one row for each period (idempotence)", async () => {
    const created = await make({ leadMin: 0 });
    for (const when of [at(MONDAY, "08:05"), at(MONDAY, "08:05"), at(MONDAY, "13:00")]) sweep(when);
    expect(rows(created.id)).toHaveLength(1);
    // Nobody swept on the 5th; the next sweep, on the 6th, makes both days once.
    sweep(at("2027-01-06", "09:00"));
    sweep(at("2027-01-06", "09:00"));
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-05", "2027-01-06"]);
    expect(new Set(rows(created.id).map((row) => row.todoId)).size).toBe(3);
    const todos = db.prepare("SELECT COUNT(*) FROM work_items WHERE source_ref LIKE ?").pluck().get(`calendar-series:${created.id}:%`);
    expect(todos).toBe(3);
  });

  it("cannot hold a second row for a period, whoever writes it", async () => {
    const created = await make();
    const insert = () => db.prepare("INSERT INTO calendar_occurrences (series_id, period_start, todo_id, due_at, kind) VALUES (?, ?, 'LON-9999', ?, 'must_do')").run(created.id, MONDAY, at("2027-01-05", "00:00"));
    expect(insert).toThrow(/UNIQUE|PRIMARY KEY/);
  });
});

describe("must-do stacking (FR-043, FR-044)", () => {
  it("leaves a missed occurrence open and makes the next beside it", async () => {
    const created = await make({ leadMin: 0 });
    sweep(at("2027-01-05", "09:00"));
    const todos = rows(created.id);
    expect(todos).toHaveLength(2);
    expect(todos.map((row) => statusOf(row.todoId))).toEqual(["backlog", "backlog"]);
    const view = (await expectStatus(call("GET", "/api/calendar/series"), 200)).series[0];
    expect(view).toMatchObject({ openCount: 2, overdueCount: 1, atRisk: null });
  });

  it("places a missed occurrence before the next of the same series, since the placer works soonest due first (FR-043)", async () => {
    const created = await make({ leadMin: 0, template: { title: "Tidy", estimateMin: 60 } });
    sweep(at("2027-01-05", "09:00"));
    await settle();
    const [older, newer] = rows(created.id);
    const first = async (todoId: string) => Math.min(...(await blocksOf(todoId)).map((block: { start: string }) => Date.parse(block.start)));
    expect(await first(older!.todoId)).toBeLessThan(await first(newer!.todoId));
  });

  it("stops at the stack limit, drops nothing, and flags the series until the stack shrinks", async () => {
    const created = await make({ leadMin: 0, stackLimit: 3 });
    sweep(at("2027-01-10", "09:00"));
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-05", "2027-01-06"]);
    expect(rows(created.id).every((row) => statusOf(row.todoId) === "backlog")).toBe(true);
    const flagged = (await expectStatus(call("GET", "/api/calendar/series"), 200)).series[0];
    expect(flagged.atRisk).toEqual({ kind: "stack_full", open: 3, limit: 3, waiting: 4 });

    done(rows(created.id)[0]!.todoId);
    sweep(at("2027-01-10", "09:05"));
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"]);
    expect(rows(created.id)[0]).toMatchObject({ outcome: "done" });
  });

  it("brings a calendar switched on again up to date within the limit, not with every missed period (FR-045)", async () => {
    const created = await make({ leadMin: 0, stackLimit: 5 });
    setCalendar(false);
    expect(sweep(at("2027-02-04", "09:00"))).toEqual({ made: 0, skipped: 0 });
    expect(rows(created.id)).toHaveLength(1);
    setCalendar(true);
    sweep(at("2027-02-04", "09:05"));
    expect(rows(created.id)).toHaveLength(5);
    expect(rows(created.id).map((row) => statusOf(row.todoId))).toEqual(Array(5).fill("backlog"));
  });
});

describe("the moment a period ends, whatever day its Todo is due on", () => {
  // Midnight of Tuesday the 5th in each, which the Todo's whole day (Monday the 4th, the same day everywhere) is not.
  it.each([["Europe/London", "2027-01-05T00:00:00.000Z"], ["America/Los_Angeles", "2027-01-05T08:00:00.000Z"], ["Pacific/Auckland", "2027-01-04T11:00:00.000Z"]])(
    "is when one is overdue, skipped and missed, and what its warning counts to, in %s", async (timeZone, end) => {
      const before = new Date(Date.parse(end) - 60_000).toISOString();
      await expectStatus(call("PATCH", "/api/calendar/settings", { timeZone }), 200);
      vi.setSystemTime(new Date(Date.parse(end) - 18 * 3_600_000));
      const [mustDo, skippable] = [await make({ leadMin: 0 }), await make({ leadMin: 0, kind: "skippable" })];
      const [late, over] = [rows(mustDo.id)[0]!, rows(skippable.id)[0]!];
      expect([late.period, late.dueAt, over.dueAt]).toEqual([MONDAY, end, end]);

      const { buildSnapshot } = await import("../snapshot.js");
      const { place } = await import("../placer/place.js");
      const stateAt = (now: string) => place(buildSnapshot(db, "@operator", context.getConfig(), []).snapshot, now, "repair").deadlines.find((status) => status.todoId === late.todoId);
      const overdueOf = async (id: string) => (await expectStatus(call("GET", "/api/calendar/series"), 200)).series.find((one: { id: string }) => one.id === id).overdueCount;

      sweep(before);
      expect(stateAt(before)).toMatchObject({ dueAt: end });
      expect(stateAt(before)!.state).not.toBe("missed");
      expect([await overdueOf(mustDo.id), statusOf(over.todoId)]).toEqual([0, "backlog"]);

      sweep(end);
      expect(stateAt(end)).toMatchObject({ dueAt: end, state: "missed" });
      expect([await overdueOf(mustDo.id), statusOf(over.todoId)]).toEqual([1, "cancelled"]);
    });
});

describe("skippable series (FR-045, FR-046, research R10)", () => {
  it("closes an open occurrence as skipped when its successor is due, and shows it still", async () => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    const monday = rows(created.id)[0]!.todoId;
    sweep(at("2027-01-05", "00:00"));
    expect(rows(created.id).map((row) => [row.period, row.outcome])).toEqual([["2027-01-04", "skipped"], ["2027-01-05", null]]);
    expect(statusOf(monday)).toBe("cancelled");
    // Said in words wherever it is read, as a reason is.
    expect(db.prepare("SELECT reason FROM calendar_changes WHERE entity = 'series' AND json_extract(after, '$.skipped') = ?").pluck().get(monday)).toBe("The next one was due");
    const view = (await expectStatus(call("GET", "/api/calendar/series"), 200)).series[0];
    expect(view.occurrences.map((occurrence: { periodStart: string; outcome: string | null }) => [occurrence.periodStart, occurrence.outcome])).toEqual([["2027-01-04", "skipped"], ["2027-01-05", null]]);
  });

  it.each(["in_review", "executing"])("leaves one that is %s open and overdue when its successor is due, until that work is over (call C39)", async (status) => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    const monday = rows(created.id)[0]!.todoId;
    const setStatus = (to: string) => db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run(to, monday);
    setStatus(status);
    sweep(at("2027-01-05", "09:10"));
    expect(statusOf(monday)).toBe(status);
    expect(rows(created.id).map((row) => [row.period, row.outcome])).toEqual([["2027-01-04", null], ["2027-01-05", null]]);
    expect((await expectStatus(call("GET", "/api/calendar/series"), 200)).series[0]).toMatchObject({ openCount: 2, overdueCount: 1 });
    setStatus("backlog");
    sweep(at("2027-01-05", "09:15"));
    expect(rows(created.id)[0]).toMatchObject({ outcome: "skipped" });
  });

  it("leaves one open while a sub-Todo of it is", async () => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    const monday = rows(created.id)[0]!.todoId;
    const child = await createTodo({ title: "part", parentId: monday });
    sweep(at("2027-01-05", "09:10"));
    expect([statusOf(monday), statusOf(child)]).toEqual(["backlog", "backlog"]);
    done(child);
    sweep(at("2027-01-05", "09:15"));
    expect(statusOf(monday)).toBe("cancelled");
  });

  it("never counts a skipped occurrence as done, and leaves a done one done", async () => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    done(rows(created.id)[0]!.todoId);
    sweep(at("2027-01-05", "00:00"));
    expect(rows(created.id)[0]).toMatchObject({ outcome: "done" });
    expect(statusOf(rows(created.id)[0]!.todoId)).toBe("done");
  });

  it("makes only the current period after a calendar was off, closing what was left open", async () => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    setCalendar(false);
    sweep(at("2027-01-20", "09:00"));
    expect(rows(created.id)).toHaveLength(1);
    expect(rows(created.id)[0]!.closedAt).toBeNull();
    setCalendar(true);
    sweep(at("2027-01-20", "09:05"));
    expect(rows(created.id).map((row) => [row.period, row.outcome])).toEqual([["2027-01-04", "skipped"], ["2027-01-20", null]]);
  });

  it("is skipped by hand and recorded as the calendar's own skip, or for a must-do as that person's (FR-046)", async () => {
    const skippable = await make({ kind: "skippable", leadMin: 0, template: { title: "Gym" } });
    const mustDo = await make({ kind: "must_do", leadMin: 0, template: { title: "Review" } });
    const gym = rows(skippable.id)[0]!.todoId;
    const review = rows(mustDo.id)[0]!.todoId;
    expect(await expectStatus(call("POST", `/api/calendar/occurrences/${gym}/skip`, { reason: "ill" }), 200)).toMatchObject({ skipped: true, outcome: "skipped" });
    expect(await expectStatus(call("POST", `/api/calendar/occurrences/${review}/skip`, {}), 200)).toMatchObject({ skipped: true, outcome: "skipped_by_person" });
    expect([statusOf(gym), statusOf(review)]).toEqual(["cancelled", "cancelled"]);
    expect((await call("POST", `/api/calendar/occurrences/${review}/skip`, {})).status).toBe(409);
    expect((await call("POST", "/api/calendar/occurrences/LON-99999/skip", {})).status).toBe(404);
  });
});

describe("editing, pausing and ending (FR-047, FR-048)", () => {
  it("changes only occurrences not yet made", async () => {
    const created = await make({ leadMin: 0 });
    const before = rows(created.id)[0]!.todoId;
    await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { template: { title: "Monthly review", estimateMin: 90 } }), 200);
    sweep(at("2027-01-05", "09:00"));
    const [first, second] = rows(created.id);
    expect(store.getWorkItem(first!.todoId)!.title).toBe("Weekly review");
    expect(store.getWorkItem(second!.todoId)!.title).toBe("Monthly review");
    expect(first!.todoId).toBe(before);
  });

  it("makes nothing while paused, leaves open occurrences as they are, and carries on when resumed", async () => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { paused: true }), 200);
    expect(sweep(at("2027-01-07", "09:00"))).toEqual({ made: 0, skipped: 0 });
    expect(rows(created.id)).toHaveLength(1);
    expect(statusOf(rows(created.id)[0]!.todoId)).toBe("backlog");
    await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { paused: false }), 200);
    expect(rows(created.id).map((row) => [row.period, row.outcome])).toEqual([["2027-01-04", "skipped"], ["2027-01-07", null]]);
  });

  it("owes no period of an edited rule that was over before the edit (FR-047)", async () => {
    const created = await make({ leadMin: 0, rule: { freq: "weekly", interval: 1, days: ["mon"] } });
    for (const when of ["2027-01-11", "2027-01-18", "2027-01-25"]) {
      sweep(at(when, "09:00"));
      for (const row of rows(created.id)) if (!row.closedAt) done(row.todoId);
    }
    sweep(at("2027-01-28", "09:00"));
    await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { rule: { freq: "weekly", interval: 1, days: ["tue"] } }), 200);
    sweep(at("2027-01-28", "09:05"));
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"]);
    sweep(at("2027-02-02", "09:00"));
    expect(rows(created.id).at(-1)!.period).toBe("2027-02-02");
  });

  it("owes a resumed must-do series no period that passed while it was paused (FR-048)", async () => {
    const created = await make({ leadMin: 0 });
    await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { paused: true }), 200);
    sweep(at("2027-01-08", "09:00"));
    await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { paused: false }), 200);
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-08"]);
  });

  it("keeps what a full stack still owes when a save repeats the same rule, as the editor's does", async () => {
    const created = await make({ leadMin: 0, stackLimit: 2, rule: { freq: "weekly", interval: 1 } });
    sweep(at("2027-01-19", "09:00"));
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-11"]);
    await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, {
      template: { title: "Renamed" }, rule: { days: ["mon"], interval: 1, freq: "weekly" }, startsOn: MONDAY, kind: "must_do", paused: false, stackLimit: 3,
    }), 200);
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-11", "2027-01-18"]);
  });

  it("leaves the overdue occurrences of a must-do open when it becomes skippable, and skips only later ones", async () => {
    const created = await make({ leadMin: 0 });
    sweep(at("2027-01-07", "09:00"));
    await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { kind: "skippable" }), 200);
    expect(rows(created.id).map((row) => statusOf(row.todoId))).toEqual(Array(4).fill("backlog"));
    sweep(at("2027-01-08", "09:00"));
    sweep(at("2027-01-09", "09:00"));
    expect(rows(created.id).map((row) => [row.period, row.outcome])).toEqual([
      ["2027-01-04", null], ["2027-01-05", null], ["2027-01-06", null], ["2027-01-07", null], ["2027-01-08", "skipped"], ["2027-01-09", null],
    ]);
  });

  it("owes none of the periods a skippable series left unmade once it becomes a must-do", async () => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    sweep(at("2027-01-08", "09:00"));
    await expectStatus(call("PATCH", `/api/calendar/series/${created.id}`, { kind: "must_do" }), 200);
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-08"]);
  });

  it("makes no period that starts after its end date", async () => {
    const created = await make({ leadMin: 0, endsOn: "2027-01-05" });
    sweep(at("2027-01-09", "09:00"));
    expect(rows(created.id).map((row) => row.period)).toEqual(["2027-01-04", "2027-01-05"]);
  });

  it("is deleted with its open occurrences left, or closed with it when asked", async () => {
    const kept = await make({ leadMin: 0, template: { title: "Kept" } });
    const closed = await make({ leadMin: 0, template: { title: "Closed" } });
    expect(await expectStatus(call("DELETE", `/api/calendar/series/${kept.id}`), 200)).toMatchObject({ deleted: true, closed: 0 });
    expect(await expectStatus(call("DELETE", `/api/calendar/series/${closed.id}?closeOpen=true`), 200)).toMatchObject({ deleted: true, closed: 1 });
    expect(statusOf(rows(kept.id)[0]!.todoId)).toBe("backlog");
    expect(statusOf(rows(closed.id)[0]!.todoId)).toBe("cancelled");
    sweep(at("2027-01-09", "09:00"));
    expect(rows(kept.id)).toHaveLength(1);
    expect((await expectStatus(call("GET", "/api/calendar/series"), 200)).series).toEqual([]);
  });
});

describe("a change that moves which periods there are (FR-047, FR-048)", () => {
  const patch = (id: string, body: Record<string, unknown>) => expectStatus(call("PATCH", `/api/calendar/series/${id}`, body), 200);
  const periods = (id: string) => rows(id).map((row) => row.period);

  it("makes no Todo for a past day when weekly becomes daily, or the first day moves by one", async () => {
    const weekly = await make({ leadMin: 0, rule: { freq: "weekly", interval: 1 } });
    const other = await make({ leadMin: 0, rule: { freq: "daily", interval: 2 } });
    sweep(at("2027-01-12", "09:00"));
    for (const row of [...rows(weekly.id), ...rows(other.id)]) done(row.todoId);
    sweep(at("2027-01-13", "09:00"));
    const before = [periods(weekly.id), periods(other.id)];
    await patch(weekly.id, { rule: { freq: "daily", interval: 1 } });
    await patch(other.id, { startsOn: "2027-01-05" });
    expect(periods(weekly.id)).toEqual([...before[0]!, "2027-01-13"]);
    expect(periods(other.id)).toEqual([...before[1]!, "2027-01-13"]);
    expect((await expectStatus(call("GET", "/api/calendar/series"), 200)).series.map((row: { atRisk: unknown }) => row.atRisk)).toEqual([null, null]);
  });

  it("starts a series again from the period now running when its past end date is moved on or cleared", async () => {
    for (const endsOn of [null, "2027-03-01"]) {
      vi.setSystemTime(new Date(at(MONDAY, "08:00")));
      const created = await make({ leadMin: 0, endsOn: "2027-01-05" });
      sweep(at("2027-01-05", "09:00"));
      vi.setSystemTime(new Date(at("2027-01-12", "09:00")));
      await patch(created.id, { endsOn });
      expect(periods(created.id)).toEqual(["2027-01-04", "2027-01-05", "2027-01-12"]);
    }
  });
});

describe("an occurrence opened again", () => {
  const reopen = (todoId: string) => db.prepare("UPDATE work_items SET status = 'backlog', closed_at = NULL WHERE id = ?").run(todoId);

  it("counts in its must-do's stack again, and can be skipped again", async () => {
    const created = await make({ leadMin: 0, stackLimit: 2 });
    const first = rows(created.id)[0]!.todoId;
    done(first);
    sweep(at("2027-01-05", "09:00"));
    reopen(first);
    sweep(at("2027-01-06", "09:00"));
    expect(rows(created.id).map((row) => [row.period, row.outcome])).toEqual([["2027-01-04", null], ["2027-01-05", null]]);
    const view = (await expectStatus(call("GET", "/api/calendar/series"), 200)).series[0];
    expect(view).toMatchObject({ openCount: 2, overdueCount: 2, atRisk: { kind: "stack_full", waiting: 1 } });
    expect(await expectStatus(call("POST", `/api/calendar/occurrences/${first}/skip`, {}), 200)).toMatchObject({ outcome: "skipped_by_person" });
  });

  it("is not skipped again by the calendar once a person opened a skipped one", async () => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    const monday = rows(created.id)[0]!.todoId;
    sweep(at("2027-01-05", "09:00"));
    expect(statusOf(monday)).toBe("cancelled");
    reopen(monday);
    sweep(at("2027-01-06", "09:00"));
    expect(statusOf(monday)).toBe("backlog");
    expect(rows(created.id).map((row) => [row.period, row.outcome])).toEqual([["2027-01-04", null], ["2027-01-05", "skipped"], ["2027-01-06", null]]);
    done(monday);
    sweep(at("2027-01-06", "10:00"));
    expect(rows(created.id)[0]).toMatchObject({ outcome: "done" });
  });
});

describe("a dispatch scheduled on an occurrence that is closed", () => {
  const EVENING = at(MONDAY, "20:00");
  const status = (id: string, to: string) => expectStatus(call("PUT", `/api/work-items/${id}/status`, { status: to, note: "test" }), 200);
  const arm = (id: string) => expectStatus(call("POST", `/api/work-items/${id}/dispatch`, { at: EVENING }), 200);
  /** What is started when the evening comes. */
  const startedAt = async (when: string): Promise<string[]> => {
    const { fireDueDispatchSchedules } = await import("../../gateway/dispatch-schedule-fire.js");
    const start = vi.fn((item: { id: string }) => ({ ok: true, status: 201, body: { workItemId: item.id, sessionId: "s-1", status: "running", reused: false } }));
    vi.setSystemTime(new Date(when));
    fireDueDispatchSchedules(context, { start: start as never });
    return start.mock.calls.map(([item]) => item.id);
  };

  it.each([
    ["skipped", (id: string) => expectStatus(call("POST", `/api/calendar/occurrences/${id}/skip`, {}), 200)],
    ["done", (id: string) => status(id, "done")],
    ["cancelled", (id: string) => status(id, "cancelled")],
    ["closed with its series", (_id: string, seriesId: string) => expectStatus(call("DELETE", `/api/calendar/series/${seriesId}?closeOpen=true`), 200)],
  ])("is dropped when it is %s, so opening it again does not bring it back", async (_how, close) => {
    const created = await make({ leadMin: 0 });
    const { todoId } = rows(created.id)[0]!;
    await arm(todoId);
    await close(todoId, created.id);
    expect(store.listWorkItemEvents(todoId).filter((event) => event.kind === "dispatch_schedule_cancelled").map((event) => event.detail)).toEqual([
      { at: EVENING, by: "operator", reason: "the occurrence was closed" },
    ]);
    await status(todoId, "backlog");
    expect((await expectStatus(call("GET", `/api/work-items/${todoId}`), 200)).scheduledDispatch).toBeUndefined();
    expect(await startedAt(EVENING)).toEqual([]);
    expect(statusOf(todoId)).toBe("backlog");
  });

  it.each([
    ["Pacific/Auckland", "2027-01-11T11:00:00.000Z"], ["America/New_York", "2027-01-12T05:00:00.000Z"],
  ])("fires on one armed for its whole day as that day begins in %s, and tells readers the day", async (zone, begins) => {
    db.prepare("UPDATE calendar_owners SET time_zone = ?").run(zone);
    const created = await make({ leadMin: 14 * 24 * 60, startsOn: "2027-01-12", template: { title: `Whole day in ${zone}`, estimateMin: 60 } });
    const { todoId } = rows(created.id).find((row) => row.period === "2027-01-12")!;
    await expectStatus(call("POST", `/api/work-items/${todoId}/dispatch`, { at: "2027-01-12" }), 200);
    // The board's list and the Todo are told one day, the same for a reader in any zone.
    const day = { startAt: at("2027-01-12", "00:00"), startDateOnly: true, dueAt: at("2027-01-12", "00:00"), dueDateOnly: true };
    const listed = (await expectStatus(call("GET", `/api/work-items?department=platform&sprint=all&limit=100&text=${encodeURIComponent(`Whole day in ${zone}`)}`), 200)).workItems.find((item: { id: string }) => item.id === todoId);
    expect(listed).toMatchObject({ ...day, scheduledDispatch: { at: "2027-01-12" } });
    const one = await expectStatus(call("GET", `/api/work-items/${todoId}`), 200);
    expect([one.workItem, one.scheduledDispatch]).toMatchObject([day, { at: "2027-01-12" }]);
    expect(await startedAt(new Date(Date.parse(begins) - 60_000).toISOString())).toEqual([]);
    expect(await startedAt(begins)).toEqual([todoId]);
  });

  it("can be scheduled afresh once it is open again, and stays on a Todo that does not repeat", async () => {
    const { todoId } = rows((await make({ leadMin: 0 })).id)[0]!;
    const plain = await createTodo({ title: "once", department: "platform" });
    for (const id of [todoId, plain]) {
      await arm(id);
      await status(id, "done");
      await status(id, "backlog");
    }
    expect(await startedAt(EVENING)).toEqual([plain]);
    vi.setSystemTime(new Date(at(MONDAY, "19:00")));
    await arm(todoId);
    expect(await startedAt(EVENING)).toEqual([todoId]);
  });
});

describe("an occurrence whose close was undone", () => {
  const EVENING = at(MONDAY, "20:00");
  const move = (id: string, body: Record<string, unknown>) => expectStatus(call("PUT", `/api/work-items/${id}/status`, body), 200);
  const closeAndUndo = async (id: string) => {
    await move(id, { status: "done" });
    await settle();
    expect(db.prepare("SELECT outcome FROM calendar_occurrences WHERE todo_id = ?").pluck().get(id)).toBe("done");
    await move(id, { status: "backlog", undoClose: true });
    await settle();
  };

  it("has the start that was scheduled on it again, as it was armed", async () => {
    const { todoId } = rows((await make({ leadMin: 0 })).id)[0]!;
    await expectStatus(call("POST", `/api/work-items/${todoId}/dispatch`, { at: EVENING }), 200);
    const read = async () => [
      (await expectStatus(call("GET", `/api/work-items/${todoId}`), 200)).scheduledDispatch,
      db.prepare("SELECT * FROM work_item_dispatch_schedules WHERE work_item_id = ?").get(todoId),
    ];
    const before = await read();
    expect(before[0]).toMatchObject({ at: EVENING });
    await closeAndUndo(todoId);
    expect(await read()).toEqual(before);
  });

  it("is open in its series as if it had never closed, so the calendar still skips a skippable one", async () => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    const { todoId } = rows(created.id)[0]!;
    const row = () => db.prepare("SELECT * FROM calendar_occurrences WHERE todo_id = ?").get(todoId);
    const before = row();
    await closeAndUndo(todoId);
    expect(row()).toEqual(before);
    sweep(at("2027-01-05", "09:00"));
    expect(statusOf(todoId)).toBe("cancelled");
  });
});

describe("the status follower", () => {
  it("makes room in a full stack as soon as an occurrence is closed, with no sweep", async () => {
    const created = await make({ leadMin: 0, stackLimit: 1 });
    // Not on the hour, when the hourly job would start under this test.
    vi.setSystemTime(new Date(at("2027-01-05", "09:10")));
    await expectStatus(call("PUT", `/api/work-items/${rows(created.id)[0]!.todoId}/status`, { status: "cancelled", note: "no longer" }), 200);
    await settle();
    expect(rows(created.id).map((row) => [row.period, row.outcome])).toEqual([["2027-01-04", "skipped_by_person"], ["2027-01-05", null]]);
  });
});

describe("a board the owner can no longer read", () => {
  it("makes nothing and says why, and does not move to another board", async () => {
    const created = await make({ leadMin: 0 });
    // The board turns private and the operator, its owner's slot, is no member of it.
    makePrivate(db, "platform", { personalOwner: "user:somebody-else" });
    sweep(at("2027-01-07", "09:00"));
    expect(rows(created.id)).toHaveLength(1);
    const stored = series.readSeries(db, created.id)!;
    expect(stored.board).toBe("platform");
    expect(access.seriesProblem(db, stored)).toMatchObject({ code: "board_unreadable" });
    expect(series.seriesView(db, stored, context.getConfig(), Date.now()).problem).toMatchObject({ code: "board_unreadable" });
  });
});

describe("while the calendar is off", () => {
  it("creates and closes nothing", async () => {
    const created = await make({ kind: "skippable", leadMin: 0 });
    setCalendar(false);
    expect(sweep(at("2027-01-10", "09:00"))).toEqual({ made: 0, skipped: 0 });
    expect(rows(created.id)).toHaveLength(1);
    expect(statusOf(rows(created.id)[0]!.todoId)).toBe("backlog");
  });
});

void path;

describe("what its owner is told of one (FR-037)", () => {
  const notices = async () => {
    const { CalendarNotices } = await import("../notices.js");
    fs.mkdirSync(path.join(home, "calendar"), { recursive: true });
    fs.writeFileSync(path.join(home, "calendar", "operator.md"), "---\nnotify:\n  blockStart: true\n  leadMin: 5\n  dailyPlan: true\n---\n");
    db.prepare("DELETE FROM calendar_notices").run();
    const told: string[] = [];
    const notice = new CalendarNotices({
      config: () => context.getConfig(), home, emit: ({ notice: { title, body } }) => void told.push(`${title} ${body}`),
      setTimer: () => 1, clearTimer: () => undefined,
    });
    return { told, at: (clock: string) => { vi.setSystemTime(new Date(at(MONDAY, clock))); notice.tick(); } };
  };
  afterEach(() => fs.rmSync(path.join(home, "calendar"), { recursive: true, force: true }));
  const daily = { kind: "skippable", leadMin: 0, template: { title: "Tidy", estimateMin: 30 } };

  it("is its start and its place in the day's plan while it is open", async () => {
    await make({ ...daily, fixedTime: "09:30" });
    await settle();
    const owner = await notices();
    owner.at("09:00");
    owner.at("09:25");
    expect(owner.told).toEqual(["Today's plan: 1 block 09:30–10:00 Tidy", expect.stringMatching(/^Starting at 09:30: Tidy /)]);
  });

  it.each([
    ["after its block went", true],
    ["before that, its notice having fallen due while it was closed", false],
  ])("is all of that again once it is opened again, %s", async (_when, repaired) => {
    const { transition } = await import("../../work-items/transitions.js");
    const { id } = await make({ ...daily, fixedTime: "09:30" });
    await settle();
    const { todoId } = rows(id)[0]!;
    const owner = await notices();
    const blocks = () => db.prepare("SELECT count(*) FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(todoId);
    await expectStatus(call("POST", `/api/calendar/occurrences/${todoId}/skip`, {}), 200);
    if (repaired) await settle();
    expect(blocks()).toBe(repaired ? 0 : 1);
    if (!repaired) owner.at("09:26");
    db.prepare("DELETE FROM calendar_notices WHERE kind = 'daily_plan'").run();
    owner.told.length = 0;
    transition(todoId, "backlog", "operator", { human: true });
    await settle();
    expect(blocks()).toBe(1);
    owner.at(repaired ? "09:00" : "09:27");
    owner.at("09:28");
    expect(owner.told.sort()).toEqual([expect.stringMatching(/^Starting at 09:30: Tidy /), "Today's plan: 1 block 09:30–10:00 Tidy"]);
  });

  it.each([
    ["skipped by hand", async (_id: string, todoId: string) => void await expectStatus(call("POST", `/api/calendar/occurrences/${todoId}/skip`, {}), 200)],
    ["closed with its series", async (id: string) => void await expectStatus(call("DELETE", `/api/calendar/series/${id}?closeOpen=true`), 200)],
    ["skipped by the calendar", async (_id: string, todoId: string) => {
      db.prepare("UPDATE calendar_occurrences SET due_at = ? WHERE todo_id = ?").run(at(MONDAY, "07:00"), todoId);
      expect(sweep(at(MONDAY, "08:00")).skipped).toBe(1);
    }],
    ["done", async (_id: string, todoId: string) => void done(todoId)],
  ])("is nothing once it is %s, even before its block is gone", async (_how, close) => {
    const { id } = await make({ ...daily, fixedTime: "09:30" });
    await settle();
    const { todoId } = rows(id)[0]!;
    await close(id, todoId);
    const blocks = () => db.prepare("SELECT count(*) FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(todoId);
    expect(blocks()).toBe(1);
    const owner = await notices();
    owner.at("09:00");
    owner.at("09:25");
    expect(owner.told).toEqual(["Today's plan: nothing planned "]);
  });
});
