import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config, context, home } from "../../gateway/__tests__/todo-route-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, settle, startCalendar, stopCalendar } from "./placement-harness.js";

/**
 * The days a repeat with no fixed time has to come, before its Todo is made: each has a time of its own, which the placer chose, so
 * other work is planned around it and its Todo takes it. The clock is Monday 4 January 2027, 08:00 in London, which is UTC in
 * winter, and a Todo is made at most twelve hours before its day.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let series: typeof import("../series.js");

interface Preview { seriesId: string; date: string; start: string | null; end: string | null; planned?: true }

beforeAll(async () => {
  ({ db } = await startCalendar());
  series = await import("../series.js");
  await createTodo({ title: "seed", department: "platform" });
}, 60_000);
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
  for (const table of ["calendar_series", "calendar_occurrences"]) db.prepare(`DELETE FROM ${table}`).run();
  db.prepare("UPDATE calendar_owners SET time_zone = 'Europe/London'").run();
  (context as { getConfig: typeof config }).getConfig = () => ({ ...config(), calendar: { enabled: true, timeZone: "Europe/London" } });
});

async function make(body: Record<string, unknown> = {}, template: Record<string, unknown> = {}) {
  const reply = await expectStatus(call("POST", "/api/calendar/series", {
    board: "platform", template: { title: "Stretch", estimateMin: 60, ...template }, rule: { freq: "daily", interval: 1 }, kind: "must_do",
    startsOn: MONDAY, stackLimit: 20, ...body,
  }), 201);
  return reply.series as { id: string; occurrences: Array<{ todoId: string; periodStart: string }> };
}

const previewsOf = async (from = MONDAY, to = "2027-01-20"): Promise<Preview[]> => (await readCalendar(from, to)).previews as Preview[];
const times = (previews: readonly Preview[]) => previews.map((preview) => `${preview.date} ${preview.start?.slice(11, 16)}-${preview.end?.slice(11, 16)}`);

describe("a repeat with no fixed time", () => {
  it("shows each day to come at a time of its own, across the planning horizon, and none beyond", async () => {
    await make();
    const previews = await previewsOf();
    expect(previews.map((preview) => preview.date)).toEqual(Array.from({ length: 16 }, (_, index) => `2027-01-${String(5 + index).padStart(2, "0")}`));
    // Each working day has its time, on that day and as long as the repeat's estimate. A weekend has no working hours, so no room: a line.
    const weekend = new Set(["2027-01-09", "2027-01-10", "2027-01-16", "2027-01-17"]);
    for (const { date, start, end, planned: chosen } of previews) {
      // The fourteen days of the horizon, today first, are planned; the days after it are lines on their day, as they were.
      if (weekend.has(date) || date > "2027-01-17") {
        expect([start, end, chosen]).toEqual([null, null, undefined]);
        continue;
      }
      expect(chosen).toBe(true);
      expect(start!.slice(0, 10)).toBe(date);
      expect(Date.parse(end!) - Date.parse(start!)).toBe(60 * 60_000);
    }
  });

  it("is placed at its preferred time, within how far it may move", async () => {
    await make({}, { preferredTime: "12:30", preferredFlexMin: 60 });
    expect(times(await previewsOf(MONDAY, "2027-01-07"))).toEqual(["2027-01-05 12:30-13:30", "2027-01-06 12:30-13:30", "2027-01-07 12:30-13:30"]);
  });

  it("goes to the nearest free time when its time is taken, and says nothing is lost on a day with no room", async () => {
    await expectStatus(call("POST", "/api/calendar/busy", { start: at("2027-01-06", "12:00"), end: at("2027-01-06", "14:00") }), 201);
    await make({}, { preferredTime: "12:30", preferredFlexMin: 30 });
    const found = times(await previewsOf(MONDAY, "2027-01-06"));
    expect(found[0]).toBe("2027-01-05 12:30-13:30");
    // Wednesday's lunchtime is a meeting: it is placed beside it.
    expect(found[1]).toMatch(/^2027-01-06 (11:00-12:00|14:00-15:00)$/);
  });

  it("is not a time of a repeat at a fixed time, which stays as it was", async () => {
    await make({ fixedTime: "09:30" });
    const previews = await previewsOf(MONDAY, "2027-01-06");
    expect(times(previews)).toEqual(["2027-01-05 09:30-10:30", "2027-01-06 09:30-10:30"]);
    expect(previews.every((preview) => preview.planned === undefined)).toBe(true);
  });

  it("is a line on its day, as it was, for a repeat that starts its employee and takes none of the person's time", async () => {
    await make({ fixedTime: null }, { assignee: "insider", autoStart: true });
    const previews = await previewsOf(MONDAY, "2027-01-06");
    expect(previews.every((preview) => preview.start === null && preview.planned === undefined)).toBe(true);
  });
});

describe("other work and the time a preview holds", () => {
  it("is planned around it, so no block of other work lies in a preview's time", async () => {
    await make({}, { preferredTime: "10:00", preferredFlexMin: 30 });
    // Enough work to fill every working day of the horizon: it must leave each preview's hour alone.
    const big = await planned("Big report", { estimateMin: 1800 }, {});
    await settle();
    const held = (await previewsOf()).map((preview) => ({ start: Date.parse(preview.start!), end: Date.parse(preview.end!) }));
    const blocks = await blocksOf(big);
    expect(blocks.length).toBeGreaterThan(3);
    for (const block of blocks) {
      for (const span of held) expect(Date.parse(block.start) < span.end && span.start < Date.parse(block.end)).toBe(false);
    }
  });

  it("moves when time is taken, and a block that is placed stays", async () => {
    await make({}, { preferredTime: "12:30", preferredFlexMin: 60 });
    const before = times(await previewsOf(MONDAY, "2027-01-06"));
    expect(before).toEqual(["2027-01-05 12:30-13:30", "2027-01-06 12:30-13:30"]);
    await expectStatus(call("POST", "/api/calendar/busy", { start: at("2027-01-05", "12:00"), end: at("2027-01-05", "14:00") }), 201);
    const after = times(await previewsOf(MONDAY, "2027-01-06"));
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).toBe(before[1]);
  });
});

describe("a repair and a re-plan", () => {
  it("leaves the previews where they are, and the work already placed", async () => {
    await make({}, { preferredTime: "12:30", preferredFlexMin: 60 });
    const other = await planned("Report", { estimateMin: 300 }, {});
    await settle();
    const before = { previews: times(await previewsOf()), blocks: (await blocksOf(other)).map((block) => [block.start, block.end]) };
    for (let again = 0; again < 2; again++) {
      expect(context.calendarRepair!.run("@operator")).toBeDefined();
      await settle();
    }
    expect({ previews: times(await previewsOf()), blocks: (await blocksOf(other)).map((block) => [block.start, block.end]) }).toEqual(before);
  });

  it("is placed around a block a person pinned, and the work around the preview", async () => {
    const report = await planned("Report", { estimateMin: 60 }, {});
    await settle();
    await expectStatus(call("POST", "/api/calendar/blocks", { todoId: report, start: at("2027-01-05", "12:30"), end: at("2027-01-05", "13:30") }), 201);
    await make({}, { preferredTime: "12:30", preferredFlexMin: 60 });
    const [tuesday] = await previewsOf(MONDAY, "2027-01-05");
    expect(tuesday.start! >= at("2027-01-05", "13:30") || tuesday.end! <= at("2027-01-05", "12:30")).toBe(true);
  });

  it("leaves a preview where unpinned work already is, and a re-plan gives it its time and plans the work around it", async () => {
    // Work that fills Tuesday's lunchtime was placed before the repeat existed: a repair plans the preview around it.
    const big = await planned("Big report", { estimateMin: 800 }, {});
    await settle();
    await make({ startsOn: "2027-01-05" }, { preferredTime: "12:30", preferredFlexMin: 30 });
    const [tuesday] = await previewsOf(MONDAY, "2027-01-05");
    expect(tuesday.start).not.toBe(at("2027-01-05", "12:30"));
    expect(context.calendarRepair!.run("@operator", "replan")).toBeDefined();
    await settle();
    const [replanned] = await previewsOf(MONDAY, "2027-01-05");
    expect(replanned.start).toBe(at("2027-01-05", "12:30"));
    // The work was moved off it, and nothing of it lies in the preview's time.
    for (const block of await blocksOf(big)) expect(Date.parse(block.start) < Date.parse(replanned.end!) && Date.parse(replanned.start!) < Date.parse(block.end)).toBe(false);
  });
});

describe("the Todo made from a preview", () => {
  async function madeFor(date: string): Promise<string> {
    const row = db.prepare("SELECT todo_id AS todoId FROM calendar_occurrences WHERE period_start = ?").get(date) as { todoId: string } | undefined;
    expect(row).toBeDefined();
    return row!.todoId;
  }

  const finish = (todoId: string): void => void db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(todoId);

  it("takes its preview's time when it comes", async () => {
    await make({}, { preferredTime: "12:30", preferredFlexMin: 60 });
    const [tuesday] = await previewsOf(MONDAY, "2027-01-05");
    finish(await madeFor(MONDAY));
    vi.setSystemTime(new Date(at(MONDAY, "13:00")));
    series.sweepSeries(db, context.getConfig(), Date.now());
    await settle();
    const [block] = await blocksOf(await madeFor("2027-01-05"));
    expect([block.start, block.end]).toEqual([tuesday.start, tuesday.end]);
  });

  it("takes its preview's time when it has no preferred time, whatever else is waiting", async () => {
    await make();
    const [tuesday] = await previewsOf(MONDAY, "2027-01-05");
    // Other work asks for time first, and would take the earliest of Tuesday if it were not the repeat's.
    const other = await planned("Other work", { estimateMin: 600 }, {});
    await settle();
    expect((await blocksOf(other)).every((block) => block.start >= at("2027-01-05", "10:00") || block.start < at("2027-01-05", "00:00"))).toBe(true);
    finish(await madeFor(MONDAY));
    vi.setSystemTime(new Date(at(MONDAY, "13:00")));
    series.sweepSeries(db, context.getConfig(), Date.now());
    await settle();
    const [block] = await blocksOf(await madeFor("2027-01-05"));
    expect([block.start, block.end]).toEqual([tuesday.start, tuesday.end]);
  });

  it("is placed as usual when its preview's time has been taken", async () => {
    await make({}, { preferredTime: "12:30", preferredFlexMin: 60 });
    finish(await madeFor(MONDAY));
    vi.setSystemTime(new Date(at(MONDAY, "13:00")));
    // A meeting lands on the time after the preview was shown and before its Todo is made.
    await expectStatus(call("POST", "/api/calendar/busy", { start: at("2027-01-05", "12:00"), end: at("2027-01-05", "14:00") }), 201);
    series.sweepSeries(db, context.getConfig(), Date.now());
    await settle();
    const [block] = await blocksOf(await madeFor("2027-01-05"));
    expect(block.start < at("2027-01-05", "12:00") || block.start >= at("2027-01-05", "14:00")).toBe(true);
  });

  it("no longer has a preview of its own, and the day after has one still", async () => {
    await make();
    finish(await madeFor(MONDAY));
    vi.setSystemTime(new Date(at(MONDAY, "13:00")));
    series.sweepSeries(db, context.getConfig(), Date.now());
    await settle();
    const days = (await previewsOf(MONDAY, "2027-01-07")).map((preview) => preview.date);
    expect(days).toEqual(["2027-01-06", "2027-01-07"]);
  });
});

describe("a skipped occurrence", () => {
  it("frees its time, which another occurrence's preview then may take", async () => {
    const made = await make({ kind: "skippable" }, { preferredTime: "12:30", preferredFlexMin: 30 });
    const todoId = made.occurrences[0].todoId;
    await settle();
    const [today] = await blocksOf(todoId);
    expect(today).toBeDefined();
    await expectStatus(call("POST", `/api/calendar/occurrences/${todoId}/skip`, { owner: "@operator" }), 200);
    await settle();
    expect(await blocksOf(todoId)).toEqual([]);
    // Something that wants lunchtime today is no longer in the way.
    const other = await planned("Lunch task", { estimateMin: 60, preferredTime: "12:30", preferredFlexMin: 30 }, {});
    await settle();
    const [block] = await blocksOf(other);
    expect(block.start).toBe(today.start);
  });
});

describe("a repeat's preferred time and the Todos it made", () => {
  const starting = { assignee: "insider", autoStart: true, estimateMin: 60 };
  const fieldsOf = async (todoId: string) =>
    (await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200)) as { autoSchedule: boolean; preferredTime: string | null; preferredFlexMin: number | null };
  const patchSeries = (id: string, template: Record<string, unknown>) => expectStatus(call("PATCH", `/api/calendar/series/${id}`, { template }), 200);

  it("is given to each Todo made, and follows the switch that starts its employee, which takes none of the person's time and gives it back", async () => {
    const made = await make({}, { preferredTime: "12:30", preferredFlexMin: 120 });
    const todo = made.occurrences[0]!.todoId;
    expect(await fieldsOf(todo)).toMatchObject({ autoSchedule: true, preferredTime: "12:30", preferredFlexMin: 120 });
    await patchSeries(made.id, starting);
    expect(await fieldsOf(todo)).toMatchObject({ autoSchedule: false, preferredTime: null, preferredFlexMin: null });
    await patchSeries(made.id, { autoStart: false });
    expect(await fieldsOf(todo)).toMatchObject({ autoSchedule: true, preferredTime: "12:30", preferredFlexMin: 120 });
  });

  it("is not taken from a Todo whose own preferred time a person changed", async () => {
    const made = await make({}, { preferredTime: "12:30", preferredFlexMin: 120 });
    const todo = made.occurrences[0]!.todoId;
    const { version } = await fieldsOf(todo) as unknown as { version: number };
    await expectStatus(call("PATCH", `/api/work-items/${todo}/schedule`, { expectedVersion: version, preferredTime: "15:00" }), 200);
    await patchSeries(made.id, starting);
    expect(await fieldsOf(todo)).toMatchObject({ autoSchedule: true, preferredTime: "15:00", preferredFlexMin: 120 });
  });

  it("is given to no Todo of a repeat that starts its employee, even when its template carries one", async () => {
    const reply = await call("POST", "/api/calendar/series", {
      board: "platform", template: { title: "Triage", preferredTime: "12:30", preferredFlexMin: 60, ...starting }, rule: { freq: "daily", interval: 1 },
      kind: "must_do", startsOn: MONDAY, stackLimit: 20,
    });
    expect(reply.status).toBe(201);
    const todo = reply.body.series.occurrences[0].todoId as string;
    expect(await fieldsOf(todo)).toMatchObject({ autoSchedule: false, preferredTime: null, preferredFlexMin: null });
    // Its previews have no time of the person's either.
    expect((await previewsOf(MONDAY, "2027-01-06")).every((preview) => preview.start === null)).toBe(true);
  });
});

describe("the time a made Todo keeps is for the part of its period that is left", () => {
  const planningSnapshot = async () => {
    const { buildPlanningSnapshot } = await import("../snapshot.js");
    db.prepare("DELETE FROM calendar_work_blocks").run();
    return buildPlanningSnapshot(db, "@operator", context.getConfig() as never, Date.now(), "repair").snapshot.todos;
  };

  it("is given for a period that is running, and not for one that has gone by", async () => {
    const weekly = await make({ rule: { freq: "weekly", interval: 1, days: ["mon"] }, stackLimit: 20 });
    const daily = await make({ startsOn: "2027-01-03", stackLimit: 20 });
    const running = weekly.occurrences[0]!.todoId;
    const over = daily.occurrences.map((row) => row.todoId);
    expect(over.length).toBeGreaterThan(0);
    vi.setSystemTime(new Date(at("2027-01-06", "10:00")));
    const todos = await planningSnapshot();
    // The week of Monday the 4th has until Sunday: what is left of it is where it is kept. Yesterday's, and every day before, has none.
    const kept = todos.find((todo) => todo.id === running)?.keeps ?? [];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((span) => span.start >= at("2027-01-06", "10:00") && span.end <= at("2027-01-11", "00:00"))).toBe(true);
    for (const id of over) expect(todos.find((todo) => todo.id === id)?.keeps).toBeUndefined();
  });
});
