import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config, context } from "../../gateway/__tests__/todo-route-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, readCalendar, startCalendar, stopCalendar } from "./placement-harness.js";

/**
 * The days a repeating Todo has to come, before its Todo is made (call C65): previews in `GET /api/calendar`. The clock is
 * Monday 4 January 2027, 08:00 in London, which is UTC in winter. A Todo is made at most twelve hours before its day.
 */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let series: typeof import("../series.js");

interface Preview { seriesId: string; date: string; start: string | null; end: string | null; title: string; private: boolean }

beforeAll(async () => {
  ({ db } = await startCalendar());
  series = await import("../series.js");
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

const setCalendar = (enabled: boolean): void => {
  (context as { getConfig: typeof config }).getConfig = () => ({ ...config(), calendar: { enabled, timeZone: "Europe/London" } });
};

async function make(body: Record<string, unknown> = {}) {
  const reply = await expectStatus(call("POST", "/api/calendar/series", {
    board: "platform", template: { title: "Stretch", estimateMin: 60 }, rule: { freq: "daily", interval: 1 }, kind: "must_do",
    startsOn: MONDAY, ...body,
  }), 201);
  return reply.series as { id: string; occurrences: Array<{ todoId: string; periodStart: string }> };
}

const previewsOf = async (from = MONDAY, to = "2027-01-11"): Promise<Preview[]> => (await readCalendar(from, to)).previews as Preview[];
const days = (previews: readonly Preview[]) => previews.map((preview) => preview.date);

describe("which days have a preview", () => {
  it("shows a daily repeat on each day to come, and not on today, which has its Todo", async () => {
    const made = await make({ stackLimit: 20 });
    expect(made.occurrences.map((row) => row.periodStart)).toEqual([MONDAY]);
    const previews = await previewsOf();
    expect(days(previews)).toEqual(["2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11"]);
    expect(previews[0]).toEqual({ seriesId: made.id, date: "2027-01-05", start: null, end: null, title: "Stretch", private: false });
  });

  it("is a fixed time's own start and end, kept as the local time on the days the clocks change", async () => {
    vi.setSystemTime(new Date(at("2027-03-25", "08:00")));
    const made = await make({ startsOn: "2027-03-25", fixedTime: "09:30", stackLimit: 20, template: { title: "Standup", estimateMin: 60 } });
    const previews = await previewsOf("2027-03-26", "2027-03-31");
    expect(previews.map((preview) => [preview.date, preview.start, preview.end])).toEqual([
      ["2027-03-26", "2027-03-26T09:30:00.000Z", "2027-03-26T10:30:00.000Z"],
      ["2027-03-27", "2027-03-27T09:30:00.000Z", "2027-03-27T10:30:00.000Z"],
      // The clocks went forward in the night: 09:30 is an hour earlier in UTC.
      ["2027-03-28", "2027-03-28T08:30:00.000Z", "2027-03-28T09:30:00.000Z"],
      ["2027-03-29", "2027-03-29T08:30:00.000Z", "2027-03-29T09:30:00.000Z"],
      ["2027-03-30", "2027-03-30T08:30:00.000Z", "2027-03-30T09:30:00.000Z"],
      ["2027-03-31", "2027-03-31T08:30:00.000Z", "2027-03-31T09:30:00.000Z"],
    ]);
    // The Todo that comes takes the same instants.
    vi.setSystemTime(new Date(at("2027-03-27", "22:00")));
    series.sweepSeries(db, context.getConfig(), Date.now());
    const row = db.prepare("SELECT todo_id AS todoId FROM calendar_occurrences WHERE series_id = ? AND period_start = '2027-03-28'").get(made.id) as { todoId: string };
    const fixed = db.prepare("SELECT fixed_start AS start FROM todo_schedule WHERE todo_id = ?").get(row.todoId) as { start: string };
    expect(fixed.start).toBe("2027-03-28T08:30:00.000Z");
  });

  it("leaves out a day that was skipped, and one after its end date", async () => {
    const made = await make({ endsOn: "2027-01-07", stackLimit: 20 });
    await expectStatus(call("POST", `/api/calendar/occurrences/${made.occurrences[0]!.todoId}/skip`, {}), 200);
    // Today's Todo is skipped and gone; a skipped day stays one that has its Todo.
    expect(days(await previewsOf())).toEqual(["2027-01-05", "2027-01-06", "2027-01-07"]);
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    series.sweepSeries(db, context.getConfig(), Date.now());
    const [today] = made.occurrences;
    expect(today).toBeDefined();
    const second = db.prepare("SELECT todo_id AS todoId FROM calendar_occurrences WHERE series_id = ? AND period_start = '2027-01-05'").get(made.id) as { todoId: string };
    await expectStatus(call("POST", `/api/calendar/occurrences/${second.todoId}/skip`, {}), 200);
    expect(days(await previewsOf("2027-01-05"))).toEqual(["2027-01-06", "2027-01-07"]);
  });

  it("shows none for a repeat that is paused, ended or deleted", async () => {
    const paused = await make({ stackLimit: 20 });
    await expectStatus(call("PATCH", `/api/calendar/series/${paused.id}`, { paused: true }), 200);
    expect(await previewsOf()).toEqual([]);
    await expectStatus(call("PATCH", `/api/calendar/series/${paused.id}`, { paused: false }), 200);
    expect(await previewsOf()).not.toEqual([]);
    await expectStatus(call("DELETE", `/api/calendar/series/${paused.id}`, {}), 200);
    expect(await previewsOf()).toEqual([]);
  });

  it("shows none for a repeat whose board takes no new Todos", async () => {
    await make();
    db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('platform', '2027-01-04T07:00:00.000Z')").run();
    try {
      expect(await previewsOf()).toEqual([]);
    } finally {
      db.prepare("DELETE FROM department_archives WHERE slug = 'platform'").run();
    }
  });

  it("shows none while the calendar is off", async () => {
    await make();
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    try {
      expect(await previewsOf()).toEqual([]);
    } finally {
      await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    }
  });

  it("shows nothing for a must-do at its stack limit, which makes nothing until some are done, and the days after it", async () => {
    await make({ stackLimit: 1 });
    expect(await previewsOf()).toEqual([]);
    const roomFor = await make({ stackLimit: 3, template: { title: "Roomy" } });
    // One open, room for two more: the next two days, then it would be full.
    expect(days(await previewsOf())).toEqual(["2027-01-05", "2027-01-06"]);
    expect((await previewsOf()).every((preview) => preview.seriesId === roomFor.id)).toBe(true);
    // Finishing today's gives it room for the next, as the sweep would make it.
    db.prepare("UPDATE work_items SET status = 'done', closed_at = ? WHERE id = (SELECT todo_id FROM calendar_occurrences WHERE series_id = ?)").run(new Date().toISOString(), roomFor.id);
    expect(days(await previewsOf())).toEqual(["2027-01-05", "2027-01-06", "2027-01-07"]);
    // The default stack of five leaves room for four days beyond today's.
    await expectStatus(call("PATCH", `/api/calendar/series/${roomFor.id}`, { paused: true }), 200);
    await make({ template: { title: "Default" } });
    expect(days(await previewsOf())).toHaveLength(4);
  });

  it("shows a skippable one every day to come, whatever is open", async () => {
    await make({ kind: "skippable", stackLimit: 1 });
    expect(days(await previewsOf())).toHaveLength(7);
  });

  it("is a period's first day for a weekly repeat", async () => {
    const weekly = await make({ rule: { freq: "weekly", interval: 1, days: ["mon", "thu"] }, template: { title: "Review" } });
    expect(days(await previewsOf(MONDAY, "2027-01-18"))).toEqual(["2027-01-07", "2027-01-11", "2027-01-14", "2027-01-18"]);
    expect((await previewsOf()).every((preview) => preview.seriesId === weekly.id)).toBe(true);
  });
});

describe("what a preview is not", () => {
  it("is not stored, not a Todo and not in the counts of Todos or the calendar's changes", async () => {
    await make({ stackLimit: 20 });
    await readCalendar(MONDAY, "2027-01-11");
    const before = {
      todos: db.prepare("SELECT COUNT(*) FROM work_items").pluck().get(),
      occurrences: db.prepare("SELECT COUNT(*) FROM calendar_occurrences").pluck().get(),
      changes: db.prepare("SELECT COUNT(*) FROM calendar_changes").pluck().get(),
    };
    const view = await readCalendar(MONDAY, "2027-01-11");
    expect(view.previews.length).toBeGreaterThan(0);
    expect(db.prepare("SELECT COUNT(*) FROM work_items").pluck().get()).toBe(before.todos);
    expect(db.prepare("SELECT COUNT(*) FROM calendar_occurrences").pluck().get()).toBe(before.occurrences);
    expect(db.prepare("SELECT COUNT(*) FROM calendar_changes").pluck().get()).toBe(before.changes);
    // None is a block, a deadline, an unscheduled Todo or one of the day's loads.
    for (const preview of view.previews as Preview[]) {
      expect(preview).not.toHaveProperty("todoId");
      expect(JSON.stringify(view.blocks)).not.toContain(preview.seriesId);
      expect(JSON.stringify(view.unscheduled)).not.toContain(preview.seriesId);
    }
    expect((view.days as Array<{ plannedMin: number }>).every((day) => day.plannedMin <= 60)).toBe(true);
  });

  it("is shown for the days the read asks for and no others", async () => {
    await make({ stackLimit: 20 });
    expect(days(await previewsOf("2027-01-07", "2027-01-08"))).toEqual(["2027-01-07", "2027-01-08"]);
    expect(await previewsOf("2027-01-04", "2027-01-04")).toEqual([]);
  });
});
