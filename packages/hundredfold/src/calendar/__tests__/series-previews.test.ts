import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config, context, home } from "../../gateway/__tests__/todo-route-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, sent, settle, startCalendar, stopCalendar } from "./placement-harness.js";

/**
 * The days a repeating Todo has to come, before its Todo is made (call C65): previews in `GET /api/calendar`. The clock is
 * Monday 4 January 2027, 08:00 in London, which is UTC in winter. A Todo is made at most twelve hours before its day.
 */

for (const name of ["insider"]) {
  fs.writeFileSync(path.join(home, "org", `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n`);
}

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let identity: typeof import("../../mcp/identity.js");
let series: typeof import("../series.js");

const callerOf = (employee: string): { headers: Record<string, string>; id: string } => {
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
  return {
    id: session.id,
    headers: {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: session.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
    },
  };
};

interface Preview { seriesId: string; date: string; start: string | null; end: string | null; startsAt?: string | null; title: string; private: boolean }

beforeAll(async () => {
  ({ db, registry } = await startCalendar());
  identity = await import("../../mcp/identity.js");
  series = await import("../series.js");
  await createTodo({ title: "seed", department: "platform" });
  await createTodo({ title: "seed", department: "home" });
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
    // With no set time it has the time the placer chose for it, the first free hour of its day (series-preview-times.test.ts).
    expect(previews[0]).toEqual({
      seriesId: made.id, date: "2027-01-05", start: "2027-01-05T09:00:00.000Z", end: "2027-01-05T10:00:00.000Z", planned: true, title: "Stretch", private: false, board: "platform",
    });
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

  it.each([["listed before", true], ["listed after", false]])("shows none for a repeat whose parent is closed, %s one like it with no parent", async (_order, underFirst) => {
    const parent = await createTodo({ title: "Quarter close", department: "platform" });
    const under = await make({ parentId: parent, stackLimit: 20, template: { title: "Under" } });
    const alone = await make({ stackLimit: 20, template: { title: "Alone" } });
    // Repeats are asked in the order they were made, which the held clock would otherwise leave to their ids.
    const madeAt = db.prepare("UPDATE calendar_series SET created_at = ? WHERE id = ?");
    madeAt.run("2027-01-04T07:00:00.000Z", underFirst ? under.id : alone.id);
    madeAt.run("2027-01-04T07:01:00.000Z", underFirst ? alone.id : under.id);
    db.prepare("UPDATE work_items SET status = 'done', closed_at = ? WHERE id = ?").run(new Date().toISOString(), parent);
    const shown = new Set((await previewsOf()).map((preview) => preview.seriesId));
    expect([...shown]).toEqual([alone.id]);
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

describe("a repeat on a board its reader may not read", () => {
  const SECRET = "zebrafish ledger";
  const secret = (extra: Record<string, unknown> = {}) => make({ board: "home", template: { title: SECRET, estimateMin: 30 }, fixedTime: "11:00", stackLimit: 20, ...extra });

  it("has no title for a page reader who lost the board, as the repeats' own list says", async () => {
    await secret();
    makePrivate(db, "home", { personalOwner: "user:somebody-else" });
    // Its owner can no longer read the board, so it makes nothing at all: nothing to preview, and nothing named.
    const view = await readCalendar(MONDAY, "2027-01-11");
    expect(JSON.stringify(view)).not.toContain(SECRET);
    expect(view.previews).toEqual([]);
  });

  it("has no title for a session not on the board, and its day and time are all it is told", async () => {
    await secret();
    makePrivate(db, "home");
    grantEmployee(db, "home", "insider");
    const outsider = callerOf("route-worker");
    const reply = await expectStatus(call("GET", `/api/calendar?from=${MONDAY}&to=2027-01-11&owner=@operator`, undefined, outsider.headers), 200);
    expect(JSON.stringify(reply)).not.toContain(SECRET);
    expect(reply.previews.length).toBeGreaterThan(0);
    expect(reply.previews[0]).toEqual({ seriesId: expect.any(String), date: "2027-01-05", start: "2027-01-05T11:00:00.000Z", end: "2027-01-05T11:30:00.000Z", title: "", private: true });
    expect(JSON.stringify(reply.previews)).not.toContain("home");
  });

  it("has its title for a session on the board, which then carries the board's mark", async () => {
    await secret();
    makePrivate(db, "home");
    grantEmployee(db, "home", "insider");
    const insider = callerOf("insider");
    const reply = await expectStatus(call("GET", `/api/calendar?from=${MONDAY}&to=2027-01-11&owner=@operator`, undefined, insider.headers), 200);
    expect(reply.previews[0]).toMatchObject({ title: SECRET, private: false });
    const marks = db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(insider.id);
    expect(marks).toEqual(["home"]);
  });

  it("is told to an agent without the title, in the text its tool reads", async () => {
    await secret();
    await make({ template: { title: "Open one", estimateMin: 30 }, stackLimit: 20 });
    makePrivate(db, "home");
    const outsider = callerOf("route-worker");
    const { calendarText } = await import("../../mcp/calendar-text.js");
    const reply = await expectStatus(call("GET", `/api/calendar?from=${MONDAY}&to=2027-01-11&owner=@operator`, undefined, outsider.headers), 200);
    const text = calendarText(reply);
    expect(text).not.toContain(SECRET);
    expect(text).toContain("Repeating Todos to come, not Todos yet:");
    expect(text).toContain("(a repeating Todo you may not read)");
    expect(text).toContain("Open one");
    expect(text).toMatch(/- Wed 2027-01-06 .* \[repeating ser_\w+, not a Todo yet\]/);
  });

  it("is not in what a scheduler run is told, whoever its reader is", async () => {
    // Starting later, neither has a Todo yet, so what a run is told could only name them through a preview.
    await secret({ startsOn: "2027-01-08" });
    await make({ template: { title: "Open one", estimateMin: 30 }, stackLimit: 20, startsOn: "2027-01-08" });
    expect((await readCalendar(MONDAY, "2027-01-11")).previews).toHaveLength(8);
    const { runContext } = await import("../runs/context.js");
    const told = JSON.stringify(runContext({ db, owner: "@operator", runId: "run_test", sessionId: "00000000-0000-4000-8000-000000000001", config: context.getConfig(), now: Date.now() }));
    expect(told).not.toContain(SECRET);
    expect(told).not.toContain("Open one");
    expect(told).not.toContain("previews");
  });
});

describe("what a preview never goes to", () => {
  it("is not an event for Google, nor a change, a hook or a notice, nor in Recent changes", async () => {
    await make({ fixedTime: "11:00", stackLimit: 20, startsOn: "2027-01-08", template: { title: "Zebra stretch", estimateMin: 30 } });
    const tables = ["calendar_changes", "calendar_work_blocks", "work_items", "calendar_occurrences"];
    const count = () => tables.map((table) => db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get());
    await readCalendar(MONDAY, "2027-01-11");
    const before = count();
    const hooks = db.prepare("SELECT COUNT(*) FROM calendar_hook_runs").pluck().get();
    const { wantedEvents } = await import("../google/wanted.js");
    const wanted = wantedEvents({ db, owner: "@operator", hideTitles: false, now: Date.now() });
    expect(JSON.stringify([...wanted.values()])).not.toContain("Zebra");
    const view = await readCalendar(MONDAY, "2027-01-11");
    expect(view.previews.length).toBeGreaterThan(0);
    const changes = await expectStatus(call("GET", "/api/calendar/changes"), 200);
    expect(JSON.stringify(changes)).not.toContain("Zebra stretch");
    expect(count()).toEqual(before);
    // No hook ran and no notice was sent for what is not a change.
    expect(db.prepare("SELECT COUNT(*) FROM calendar_hook_runs").pluck().get()).toBe(hooks);
    expect(JSON.stringify(sent)).not.toContain("Zebra");
  });
});

describe("the end of a period is not a deadline (call C66)", () => {
  const todoOf = (seriesId: string): string =>
    db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start LIMIT 1").pluck().get(seriesId) as string;

  it("lists none and marks none for what an occurrence is made with, on the page and on its Todo", async () => {
    const made = await make({ template: { title: "Tidy", estimateMin: 30 }, leadMin: 0 });
    const todo = todoOf(made.id);
    await settle();
    const view = await readCalendar();
    expect(view.deadlines).toEqual([]);
    const [block] = await blocksOf(todo);
    expect(block).toBeDefined();
    expect(block!.deadlineState).toBeNull();
    const page = await expectStatus(call("GET", `/api/work-items/${todo}/schedule`), 200);
    expect(page).toMatchObject({ deadlineState: null, dueFromRepeat: true });
  });

  it("lists a due date a person changed by hand, as one that is theirs", async () => {
    const made = await make({ template: { title: "Tidy", estimateMin: 30 }, leadMin: 0 });
    const todo = todoOf(made.id);
    const item = (await expectStatus(call("GET", `/api/work-items/${todo}`), 200)).workItem as { version: number };
    await expectStatus(call("PATCH", `/api/work-items/${todo}`, { dueAt: at("2027-01-04", "17:00"), expectedVersion: item.version }), 200);
    await settle();
    const view = await readCalendar();
    expect(view.deadlines).toEqual([expect.objectContaining({ todoId: todo, dueAt: at("2027-01-04", "17:00"), dateOnly: false, kind: "soft", state: "on_track" })]);
    expect(await expectStatus(call("GET", `/api/work-items/${todo}/schedule`), 200)).toMatchObject({ deadlineState: "on_track", dueFromRepeat: false });
  });

  it("still marks a must-do that will not fit, in At risk and on its block, though it is not under Deadlines", async () => {
    // Longer than the day has hours for.
    const made = await make({ template: { title: "Marathon", estimateMin: 700 }, leadMin: 0, rule: { freq: "daily", interval: 1 } });
    const todo = todoOf(made.id);
    await settle();
    const view = await readCalendar();
    expect(view.deadlines).toEqual([]);
    expect(view.atRisk).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "deadline", todoId: todo })]));
    const states = (await blocksOf(todo)).map((block) => block.deadlineState);
    expect(states.length).toBeGreaterThan(0);
    expect(states.every((state) => state === "will_miss" || state === "at_risk")).toBe(true);
    expect(await expectStatus(call("GET", `/api/work-items/${todo}/schedule`), 200)).toMatchObject({ dueFromRepeat: true, deadlineState: expect.stringMatching(/will_miss|at_risk/) });
  });
});

describe("the time a fixed-time repeat will take", () => {
  it("is kept free for it, and its Todo takes the time with no other block moving", async () => {
    // It starts tomorrow, at 10:00 for an hour. Work that wants the whole of tomorrow is planned around that hour.
    const rep = await make({ startsOn: "2027-01-05", fixedTime: "10:00", template: { title: "Standup", estimateMin: 60 }, stackLimit: 20 });
    const work = await createTodo({ title: "Heads down", department: "platform", startAt: "2027-01-05T00:00:00.000Z", dueAt: "2027-01-05T00:00:00.000Z" });
    await expectStatus(call("PATCH", `/api/work-items/${work}/schedule`, { autoSchedule: true, estimateMin: 420, estimateKind: "confirmed", minChunkMin: 30, expectedVersion: (await expectStatus(call("GET", `/api/work-items/${work}/schedule`), 200)).version }), 200);
    await settle();
    const before = await blocksOf(work);
    expect(before.length).toBeGreaterThan(1);
    for (const block of before) expect(block.end <= at("2027-01-05", "10:00") || block.start >= at("2027-01-05", "11:00")).toBe(true);
    // Tonight its Todo is made, with the time as a fixed block of its own.
    vi.setSystemTime(new Date(at(MONDAY, "23:00")));
    series.sweepSeries(db, context.getConfig(), Date.now());
    const todo = db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ?").pluck().get(rep.id) as string;
    await settle();
    const view = await readCalendar();
    const fixed = (view.blocks as Array<{ todoId: string; start: string; end: string; source: string }>).filter((block) => block.todoId === todo);
    expect(fixed).toEqual([expect.objectContaining({ start: at("2027-01-05", "10:00"), end: at("2027-01-05", "11:00"), source: "fixed" })]);
    expect((await blocksOf(work)).map(({ id, start, end }) => ({ id, start, end }))).toEqual(before.map(({ id, start, end }) => ({ id, start, end })));
    // Nothing of it was moved, so nobody was told of a move.
    expect(JSON.stringify(sent)).not.toContain("moved");
  });
});

describe("a repeat that starts its agent", () => {
  const starting = { assignee: "insider", autoStart: true, estimateMin: 60 };

  it("keeps no hour free: work that wants the whole of tomorrow is planned over the hour it starts at", async () => {
    await make({ startsOn: "2027-01-05", fixedTime: "10:00", template: { title: "Standup", ...starting }, stackLimit: 20 });
    const work = await createTodo({ title: "Heads down", department: "platform", startAt: "2027-01-05T00:00:00.000Z", dueAt: "2027-01-05T00:00:00.000Z" });
    await expectStatus(call("PATCH", `/api/work-items/${work}/schedule`, { autoSchedule: true, estimateMin: 420, estimateKind: "confirmed", minChunkMin: 30, expectedVersion: (await expectStatus(call("GET", `/api/work-items/${work}/schedule`), 200)).version }), 200);
    await settle();
    const over = (await blocksOf(work)).filter((block) => block.start < at("2027-01-05", "11:00") && block.end > at("2027-01-05", "10:00"));
    expect(over.length).toBeGreaterThan(0);
    // The same repeat that starts nobody holds the hour, as it did.
    const { seriesPreviews } = await import("../series-preview.js");
    const held = (fixedOnly: boolean) => seriesPreviews({ db, owner: "@operator", config: context.getConfig() as never, now: Date.now(), lastDate: "2027-01-10", fixedOnly });
    expect(held(true)).toEqual([]);
    expect(held(false).length).toBeGreaterThan(0);
  });

  it("takes the planner's blocks off the Todos already made when it is switched on, and gives them back when it is switched off", async () => {
    const made = await make({ template: { title: "Standup", estimateMin: 60 }, stackLimit: 20 });
    const todo = made.occurrences[0]!.todoId;
    await settle();
    expect((await blocksOf(todo)).length).toBeGreaterThan(0);
    const patch = async (on: boolean) => expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { template: { ...(on ? starting : {}), autoStart: on } }), 200);
    await patch(true);
    await settle();
    expect(await blocksOf(todo)).toEqual([]);
    const schedule = async () => (await expectStatus(call("GET", `/api/work-items/${todo}/schedule`), 200)) as { autoSchedule: boolean };
    expect((await schedule()).autoSchedule).toBe(false);
    await patch(false);
    await settle();
    expect((await schedule()).autoSchedule).toBe(true);
    expect((await blocksOf(todo)).length).toBeGreaterThan(0);
  });

  it("is a line on its day: no start and end, and the instant it starts at, or none when it starts as its day begins", async () => {
    const timed = await make({ fixedTime: "09:30", template: { title: "Standup", ...starting }, stackLimit: 20 });
    const whole = await make({ template: { title: "Daily", ...starting }, stackLimit: 20 });
    const plain = await make({ fixedTime: "09:30", template: { title: "Stretch", estimateMin: 60 }, stackLimit: 20 });
    const previews = (await previewsOf("2027-01-05", "2027-01-05")).filter((preview) => preview.date === "2027-01-05");
    const of = (id: string) => previews.find((preview) => preview.seriesId === id) as Preview & { startsAt?: string | null };
    expect(of(timed.id)).toEqual({ seriesId: timed.id, date: "2027-01-05", start: null, end: null, startsAt: at("2027-01-05", "09:30"), title: "Standup", private: false, board: "platform" });
    expect(of(whole.id)).toEqual({ seriesId: whole.id, date: "2027-01-05", start: null, end: null, startsAt: null, title: "Daily", private: false, board: "platform" });
    expect(of(plain.id)).toEqual({ seriesId: plain.id, date: "2027-01-05", start: at("2027-01-05", "09:30"), end: at("2027-01-05", "10:30"), title: "Stretch", private: false, board: "platform" });
  });

  it("shows no preview for a start that has gone by today, as for a block that has ended", async () => {
    const timed = await make({ fixedTime: "09:30", template: { title: "Standup", ...starting }, stackLimit: 20 });
    const plain = await make({ fixedTime: "09:30", template: { title: "Stretch", estimateMin: 240 }, stackLimit: 20 });
    // Today's Todos are not made yet, so each repeat shows its day by a preview; at 10:00 the start of one is over and the block of the other is not.
    db.prepare("DELETE FROM calendar_occurrences").run();
    vi.setSystemTime(new Date(at(MONDAY, "10:00")));
    const today = (await previewsOf(MONDAY, MONDAY)).filter((preview) => preview.date === MONDAY);
    expect(today.map((preview) => preview.seriesId)).not.toContain(timed.id);
    expect(today.map((preview) => preview.seriesId)).toContain(plain.id);
  });

  it("tells a reader who may not read its board no title and no start", async () => {
    grantEmployee(db, "home", "insider");
    makePrivate(db, "home");
    await make({ board: "home", fixedTime: "09:30", template: { title: "Secret standup", ...starting }, stackLimit: 20 });
    const reader = callerOf("route-worker");
    const reply = await expectStatus(call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-11`, undefined, reader.headers), 200);
    const seen = (reply.previews as Array<Record<string, unknown>>).find((preview) => preview.date === "2027-01-05")!;
    expect(seen).toMatchObject({ title: "", private: true });
    expect(seen).not.toHaveProperty("startsAt");
    expect(JSON.stringify(reply)).not.toContain("Secret");
  });
});

describe("reading 42 days with many daily repeats", () => {
  it("stays quick with 50 of them, half at a fixed time", async () => {
    for (let index = 0; index < 50; index++) {
      await make({
        template: { title: `Habit ${index}`, estimateMin: 15 }, stackLimit: 100, kind: index % 5 === 0 ? "skippable" : "must_do",
        ...(index % 2 === 0 ? { fixedTime: `${String(7 + (index % 12)).padStart(2, "0")}:${index % 4 === 0 ? "00" : "30"}` } : {}),
      });
    }
    await readCalendar(MONDAY, "2027-02-14");
    const timed = async () => {
      const started = performance.now();
      const view = await readCalendar(MONDAY, "2027-02-14");
      return { ms: performance.now() - started, previews: (view.previews as Preview[]).length };
    };
    const runs = [await timed(), await timed(), await timed()];
    const best = Math.min(...runs.map((run) => run.ms));
    // The number the pull request quotes: one whole read of 42 days, the placer and the previews included.
    process.stdout.write(`PREVIEW-TIMING 50 daily repeats, 42 days: ${runs.map((run) => `${run.ms.toFixed(0)}ms`).join(" ")} (${runs[0]!.previews} previews)\n`);
    expect(runs[0]!.previews).toBeGreaterThan(50 * 40);
    expect(best).toBeLessThan(2500);
  }, 60_000);
});

describe("nothing in the past, and nothing that blocks a Todo", () => {
  it("shows no day before today, though a must-do still owes some, and no fixed time that has ended today", async () => {
    const owing = await make({ stackLimit: 20, template: { title: "Owing", estimateMin: 30 } });
    const timed = await make({ startsOn: "2027-01-05", fixedTime: "09:00", stackLimit: 20, template: { title: "Early", estimateMin: 30 } });
    // Four days on and nobody swept: the Todos for the 5th, 6th and 7th are still owed, and are not previews.
    vi.setSystemTime(new Date(at("2027-01-08", "14:00")));
    const view = await readCalendar("2027-01-01", "2027-01-12");
    const shown = (view.previews as Preview[]).map((preview) => [preview.seriesId === owing.id ? "owing" : "timed", preview.date]);
    expect(shown.filter(([, date]) => date! < "2027-01-08")).toEqual([]);
    expect(shown).toContainEqual(["owing", "2027-01-08"]);
    // Today's 09:00 is over: its day is not shown, the next is.
    expect(shown.filter(([which]) => which === "timed").map(([, date]) => date)).toEqual(["2027-01-09", "2027-01-10", "2027-01-11", "2027-01-12"]);
    expect((view.previews as Preview[]).every((preview) => preview.end === null || preview.end > new Date().toISOString())).toBe(true);
    expect(timed.id).toBeDefined();
  });

  it("shows two repeats at one time, and each makes its own Todo with its own fixed block", async () => {
    const [first, second] = [
      await make({ startsOn: "2027-01-05", fixedTime: "10:00", stackLimit: 20, template: { title: "Twin A", estimateMin: 30 } }),
      await make({ startsOn: "2027-01-05", fixedTime: "10:00", stackLimit: 20, template: { title: "Twin B", estimateMin: 30 } }),
    ];
    const view = (await readCalendar(MONDAY, "2027-01-06")).previews as Preview[];
    expect(view.filter((preview) => preview.date === "2027-01-05").map((preview) => preview.title).sort()).toEqual(["Twin A", "Twin B"]);
    vi.setSystemTime(new Date(at(MONDAY, "23:00")));
    series.sweepSeries(db, context.getConfig(), Date.now());
    await settle();
    const todos = [first, second].map((one) => db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = '2027-01-05'").pluck().get(one.id) as string);
    expect(todos.every(Boolean)).toBe(true);
    const blocks = (await readCalendar(MONDAY, "2027-01-06")).blocks as Array<{ todoId: string; start: string; source: string }>;
    for (const todo of todos) expect(blocks.filter((block) => block.todoId === todo)).toEqual([expect.objectContaining({ start: at("2027-01-05", "10:00"), source: "fixed" })]);
  });

  it("never lets a run's change onto the time, and its refusal names no title for a private repeat", async () => {
    const SECRET = "zebrafish ledger";
    await make({ board: "home", startsOn: "2027-01-05", fixedTime: "11:00", stackLimit: 20, template: { title: SECRET, estimateMin: 60 } });
    makePrivate(db, "home");
    const work = await planned("Heads down", { estimateMin: 60, estimateKind: "confirmed" }, { department: "platform" });
    await settle();
    const [block] = await blocksOf(work);
    const { buildSnapshot } = await import("../snapshot.js");
    const { checkChanges } = await import("../runs/validate.js");
    const { snapshot } = buildSnapshot(db, "@operator", context.getConfig(), undefined, Date.now());
    expect(snapshot.reserved).toEqual(expect.arrayContaining([{ start: at("2027-01-05", "11:00"), end: at("2027-01-05", "12:00") }]));
    const checked = checkChanges({
      snapshot, now: Date.now(), readable: () => true, unchanged: new Set([block!.id]),
      changes: [{ op: "move", todoId: work, blockId: block!.id, start: at("2027-01-05", "11:00"), end: at("2027-01-05", "12:00"), why: "w" }],
    });
    expect(checked.accepted).toEqual([]);
    expect(checked.rejected).toEqual([expect.objectContaining({ reason: expect.stringContaining("reserved") })]);
    expect(JSON.stringify(checked.rejected)).not.toContain(SECRET);
  });

  it("is no bar to a person: a block placed by hand on the time stays, and the Todo that comes is a conflict with it", async () => {
    const rep = await make({ startsOn: "2027-01-05", fixedTime: "10:00", stackLimit: 20, template: { title: "Standup", estimateMin: 60 } });
    const work = await planned("Mine", { estimateMin: 60, estimateKind: "confirmed" }, { department: "platform" });
    const placed = await expectStatus(call("POST", "/api/calendar/blocks", { todoId: work, start: at("2027-01-05", "10:00"), end: at("2027-01-05", "11:00") }), 201);
    await settle();
    expect((await blocksOf(work)).map((block) => [block.id, block.start, block.pinned])).toEqual([[placed.block.id, at("2027-01-05", "10:00"), true]]);
    vi.setSystemTime(new Date(at(MONDAY, "23:00")));
    series.sweepSeries(db, context.getConfig(), Date.now());
    await settle();
    const todo = db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ?").pluck().get(rep.id) as string;
    const view = await readCalendar(MONDAY, "2027-01-06");
    const onIt = (view.blocks as Array<{ todoId: string; start: string; source: string }>).filter((block) => block.start === at("2027-01-05", "10:00"));
    // As any fixed time over a pinned block: both stay where they are.
    expect(onIt.map((block) => block.todoId).sort()).toEqual([todo, work].sort());
    expect(view.atRisk).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "conflict" })]));
  });
});

describe("what a scheduler run is started for (its fingerprint)", () => {
  const fingerprint = async () => (await import("../runs/fingerprint.js")).fingerprintOf(db, "@operator", context.getConfig()).fingerprint;

  it("is the same after a day passes with nothing else changed, though the time kept for repeats slides on", async () => {
    await make({ startsOn: "2027-01-06", fixedTime: "10:00", stackLimit: 20, template: { title: "Standup", estimateMin: 60 } });
    await planned("Work", { estimateMin: 60, estimateKind: "confirmed" }, { department: "platform" });
    await settle();
    const { buildSnapshot } = await import("../snapshot.js");
    const reserved = () => JSON.stringify(buildSnapshot(db, "@operator", context.getConfig(), undefined, Date.now()).snapshot.reserved);
    const [before, held] = [await fingerprint(), reserved()];
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    expect(reserved()).not.toEqual(held);
    expect(await fingerprint()).toBe(before);
  });

  it("changes when a new repeat at a fixed time moves a block, as any change to what a run would plan from does", async () => {
    const work = await planned("Work", { estimateMin: 60, estimateKind: "confirmed" }, { department: "platform", startAt: "2027-01-05T00:00:00.000Z" });
    await settle();
    const [first] = await blocksOf(work);
    expect(first!.start).toBe(at("2027-01-05", "09:00"));
    const before = await fingerprint();
    await make({ startsOn: "2027-01-05", fixedTime: "09:00", stackLimit: 20, template: { title: "Standup", estimateMin: 60 } });
    await readCalendar();
    await settle();
    expect((await blocksOf(work))[0]!.start).toBe(at("2027-01-05", "10:00"));
    expect(await fingerprint()).not.toBe(before);
  });
});
