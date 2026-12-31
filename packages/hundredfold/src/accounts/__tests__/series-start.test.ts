import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-series-start-"));

// A calendar that is turned on is given its planner, which needs the template and an engine a scheduler run may be confined on.
vi.mock("../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../shared/paths.js")>()),
  TEMPLATE_DIR: fileURLToPath(new URL("../../../template", import.meta.url)),
}));
vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
// A board member's own employee runs held, on an engine version that has passed its check.
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * T110: a repeating Todo that starts its employee (call C89). The clock is the test's: the calendar's sweep is given the
 * instant it runs at, the firing pass the instant it fires at, and the start itself is a stand-in that records who it was
 * asked to start and for whom, so "once", "never" and "for nobody" are plain counts.
 */

let h: BoardHarness;
let s: PersonalWorld;
let world: typeof import("./operator-world.js");
let w: typeof import("./personal-world.js");
let store: typeof import("../../work-items/store.js");
let fire: typeof import("../../gateway/dispatch-schedule-fire.js");
let schedule: typeof import("../../work-items/dispatch-schedule.js");
let seriesLib: typeof import("../../calendar/series.js");

const MONDAY = "2027-01-04";
const at = (day: string, time: string): string => `${day}T${time}:00.000Z`;

interface Start { id: string; opts: { by?: unknown; behind?: unknown; actor?: string; promptSuffix?: string; userId?: string } }
let starts: Start[] = [];
const stand = vi.fn((item: { id: string }, _context: unknown, opts: Start["opts"]) => {
  starts.push({ id: item.id, opts });
  return { ok: true, status: 201, body: { workItemId: item.id, sessionId: "stub", status: "running", reused: false } } as never;
});

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const sam = (method: string, url: string, body?: unknown) => world.asOwner(h, s.other, method, url, body);
const member = (method: string, url: string, body?: unknown) => h.as(s.member, method, url, body);

const sweep = (when: string) => {
  vi.setSystemTime(new Date(when));
  return seriesLib.sweepSeries(h.db, h.context.getConfig(), Date.parse(when));
};
/** The gateway's firing pass at an instant, with the stand-in for the start. */
const pass = (when: string) => fire.fireDueDispatchSchedules(h.context, { now: new Date(when), start: stand as never });
const startedIds = (): string[] => starts.map((one) => one.id);
const events = (todoId: string, kind: string) => store.listWorkItemEvents(todoId).filter((event) => event.kind === kind);

async function make(who: typeof op, body: Record<string, unknown> = {}) {
  const reply = await who("POST", "/api/calendar/series", {
    board: "ops", template: { title: "Standup", assignee: "alice", autoStart: true }, rule: { freq: "daily", interval: 1 }, kind: "skippable",
    startsOn: MONDAY, leadMin: 0, ...body,
  });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.series as { id: string; occurrences: Array<{ todoId: string; periodStart: string }> };
}
const todoOf = (seriesId: string, period: string): string =>
  h.db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = ?").pluck().get(seriesId, period) as string;
/** Turn a person's assistants on, as an owner does for a board member: a start of their own employee is judged by it. */
const allowAssistants = async (userId: string, body: Record<string, unknown> = {}) => {
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  return world.asOwner(h, s.op, "PUT", `/api/people/${userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"], ...body });
};
const armOf = (todoId: string) => schedule.armedDispatchOf(h.db, todoId);

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  store = await import("../../work-items/store.js");
  fire = await import("../../gateway/dispatch-schedule-fire.js");
  schedule = await import("../../work-items/dispatch-schedule.js");
  seriesLib = await import("../../calendar/series.js");
  for (const who of [op, sam]) expect((await who("PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  expect((await member("PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
}, 120_000);
afterAll(async () => { vi.useRealTimers(); await h?.close(); });

beforeEach(() => {
  starts = [];
  stand.mockClear();
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  for (const table of ["calendar_series", "calendar_occurrences", "work_item_dispatch_schedules"]) h.db.prepare(`DELETE FROM ${table}`).run();
});
afterEach(() => { vi.setSystemTime(new Date(at(MONDAY, "08:00"))); });

describe("when each one starts", () => {
  it("starts the agent as the day begins, once, for nobody, with no block and no auto-schedule", async () => {
    const created = await make(op);
    const todo = todoOf(created.id, MONDAY);
    expect(armOf(todo)).toMatchObject({ armedBy: `series:${created.id}`, at: at(MONDAY, "00:00") });
    // It takes none of the person's time: no block, no auto-schedule, no fixed time, nothing unscheduled; it is a line on its day.
    expect((await op("GET", `/api/work-items/${todo}/schedule`)).body).toMatchObject({ autoSchedule: false, fixedStart: null, seriesId: created.id });
    const calendar = (await op("GET", "/api/calendar?from=2027-01-04&to=2027-01-11")).body;
    expect(calendar.blocks.filter((block: { todoId?: string }) => block.todoId === todo)).toEqual([]);
    expect(calendar.unscheduled.filter((item: { todoId: string }) => item.todoId === todo)).toEqual([]);
    expect(calendar.deadlines.filter((item: { todoId: string }) => item.todoId === todo)).toEqual([]);
    expect(calendar.starts).toEqual([{ todoId: todo, title: "Standup", employee: "alice", at: at(MONDAY, "00:00"), dateOnly: true, board: "ops" }]);
    expect(pass(at(MONDAY, "08:00")).fired).toBe(1);
    expect(startedIds()).toEqual([todo]);
    expect(starts[0]!.opts).toMatchObject({ by: { kind: "hook" }, behind: ["nobody"], actor: `series:${created.id}` });
    expect(starts[0]!.opts.userId).toBeUndefined();
    expect(events(todo, "dispatch_schedule_fired")[0]!.detail).toMatchObject({ by: `series:${created.id}` });
    // Started, it is no longer a line to come. A second pass, and a restart (a new sweep and a new pass), start nobody again.
    expect((await op("GET", "/api/calendar?from=2027-01-04&to=2027-01-11")).body.starts).toEqual([]);
    expect(pass(at(MONDAY, "08:01")).fired).toBe(0);
    sweep(at(MONDAY, "08:02"));
    expect(pass(at(MONDAY, "08:03")).fired).toBe(0);
    expect(startedIds()).toEqual([todo]);
  });

  it("starts at its set time, and not a minute before", async () => {
    const created = await make(op, { fixedTime: "09:30", startsOn: MONDAY });
    const todo = todoOf(created.id, MONDAY);
    expect(armOf(todo)?.at).toBe(at(MONDAY, "09:30"));
    expect((await op("GET", "/api/calendar?from=2027-01-04&to=2027-01-05")).body.starts).toEqual([{ todoId: todo, title: "Standup", employee: "alice", at: at(MONDAY, "09:30"), dateOnly: false, board: "ops" }]);
    expect(pass(at(MONDAY, "09:29")).fired).toBe(0);
    expect(pass(at(MONDAY, "09:30")).fired).toBe(1);
    expect(startedIds()).toEqual([todo]);
    expect((await op("GET", `/api/work-items/${todo}/schedule`)).body).toMatchObject({ autoSchedule: false, fixedStart: null });
  });

  it("starts once more when the gateway was off at the time, as late as it comes back, and says how late", async () => {
    const created = await make(op, { fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    // Nothing runs from Monday 09:30 until Wednesday afternoon.
    expect(pass(at("2027-01-06", "14:00")).fired).toBe(1);
    expect(startedIds()).toEqual([todo]);
    expect(events(todo, "dispatch_schedule_fired")[0]!.detail?.lateMs).toBeGreaterThan(48 * 3_600_000);
    expect(pass(at("2027-01-06", "14:05")).fired).toBe(0);
  });

  it("starts once across a clock that jumps forward and back", async () => {
    const created = await make(op, { fixedTime: "09:30" });
    expect(pass(at(MONDAY, "09:00")).fired).toBe(0);
    expect(pass(at("2027-02-01", "00:00")).fired).toBe(1);
    // The clock goes back to before it was due, and forward again: it has been started, and nothing starts it twice.
    expect(pass(at(MONDAY, "08:00")).fired).toBe(0);
    expect(pass(at("2027-03-01", "00:00")).fired).toBe(0);
    expect(startedIds()).toEqual([todoOf(created.id, MONDAY)]);
  });

  it.each([
    ["the day the clocks go forward (a whole day)", {}, "2027-03-29", at("2027-03-28", "23:00")],
    ["the day the clocks go forward (a set time)", { fixedTime: "09:30" }, "2027-03-28", at("2027-03-28", "08:30")],
    ["the day the clocks go back (a whole day)", {}, "2027-10-31", at("2027-10-30", "23:00")],
    ["the day the clocks go back (a set time)", { fixedTime: "09:30" }, "2027-10-31", at("2027-10-31", "09:30")],
  ])("starts on %s at the right instant, once", async (_label, extra, date, instant) => {
    vi.setSystemTime(new Date(at(date, "00:00")));
    const created = await make(op, { ...extra, startsOn: date });
    const todo = todoOf(created.id, date);
    expect(armOf(todo)?.at).toBe(instant);
    expect(pass(new Date(Date.parse(instant) - 60_000).toISOString()).fired).toBe(0);
    expect(pass(instant).fired).toBe(1);
    expect(pass(new Date(Date.parse(instant) + 3_600_000).toISOString()).fired).toBe(0);
  });
});

describe("when it starts nobody", () => {
  it("makes no more past the stack limit of a must-do, so starts no more, and starts the next when a place is free", async () => {
    const created = await make(op, { kind: "must_do", stackLimit: 2, leadMin: 0 });
    for (const day of ["2027-01-05", "2027-01-06", "2027-01-07"]) sweep(at(day, "08:00"));
    pass(at("2027-01-07", "09:00"));
    expect(startedIds()).toEqual([todoOf(created.id, MONDAY), todoOf(created.id, "2027-01-05")]);
    h.db.prepare("UPDATE work_items SET status = 'done', closed_at = ? WHERE id = ?").run(new Date().toISOString(), todoOf(created.id, MONDAY));
    sweep(at("2027-01-07", "10:00"));
    pass(at("2027-01-07", "10:01"));
    expect(startedIds()).toHaveLength(3);
    expect(startedIds()[2]).toBe(todoOf(created.id, "2027-01-06"));
  });

  it("starts nobody for one that was skipped, by the calendar or by hand, or closed before its time", async () => {
    const created = await make(op, { fixedTime: "09:30" });
    const monday = todoOf(created.id, MONDAY);
    // Skipped by hand before its time.
    expect((await op("POST", `/api/calendar/occurrences/${monday}/skip`, {})).status).toBe(200);
    expect(armOf(monday)).toBeUndefined();
    // Closed (done) before its time: the arm is still there, and what is judged when it comes finds it closed.
    sweep(at("2027-01-05", "08:00"));
    const tuesday = todoOf(created.id, "2027-01-05");
    h.db.prepare("UPDATE work_items SET status = 'done', closed_at = ? WHERE id = ?").run(new Date().toISOString(), tuesday);
    // Skipped by the calendar: its successor fell due.
    sweep(at("2027-01-06", "08:00"));
    const wednesday = todoOf(created.id, "2027-01-06");
    pass(at("2027-01-05", "09:31"));
    expect(startedIds()).toEqual([]);
    expect(events(tuesday, "dispatch_schedule_skipped")[0]!.detail?.reason).toMatch(/done, not backlog/);
    pass(at("2027-01-06", "09:31"));
    expect(startedIds()).toEqual([wednesday]);
  });

  it("makes its Todo all the same and starts nobody when the agent has gone, and says why once on the Todo", async () => {
    w.writeEmployee("ops", "temp-hand");
    await w.reloadOrg(h);
    const created = await make(op, { template: { title: "Tidy", assignee: "temp-hand", autoStart: true }, fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    fs.rmSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "ops", "temp-hand.yaml"));
    await w.reloadOrg(h);
    pass(at(MONDAY, "09:30"));
    pass(at(MONDAY, "09:45"));
    expect(startedIds()).toEqual([]);
    const said = events(todo, "dispatch_schedule_skipped");
    expect(said).toHaveLength(1);
    expect(said[0]!.detail?.reason).toMatch(/"temp-hand" is no longer in the roster/);
    expect(store.getWorkItem(todo)!.status).toBe("backlog");
  });
});

describe("judged each time it fires", () => {
  async function fireWithout(change: () => unknown, expectReason: RegExp, body: Record<string, unknown> = {}, who: typeof op = op) {
    const created = await make(who, { fixedTime: "09:30", ...body });
    const todo = todoOf(created.id, MONDAY);
    await change();
    pass(at(MONDAY, "09:30"));
    expect(startedIds(), `started ${startedIds()}`).toEqual([]);
    expect(events(todo, "dispatch_schedule_skipped")[0]?.detail?.reason).toMatch(expectReason);
    expect(events(todo, "dispatch_schedule_skipped")).toHaveLength(1);
    return { created, todo };
  }
  const sql = (statement: string, ...args: unknown[]) => h.db.prepare(statement).run(...args);

  it("when the series was deleted, paused or no longer starts anybody", async () => {
    const one = await fireWithout(() => sql("UPDATE calendar_series SET ended_at = ?", new Date().toISOString()), /has been deleted/);
    sql("DELETE FROM calendar_series WHERE id = ?", one.created.id);
    starts = [];
    await fireWithout(() => sql("UPDATE calendar_series SET paused = 1"), /is paused/);
    sql("DELETE FROM calendar_series");
    await fireWithout(() => sql("UPDATE calendar_series SET template = json_set(template, '$.autoStart', json('false'))"), /no longer starts/);
  });

  it("when its owner can no longer read the board it makes Todos on", async () => {
    await fireWithout(() => sql("UPDATE calendar_series SET board = ?", s.opBoard), /can no longer read the board/, {}, sam);
  });

  it("when the Todo no longer names an agent, or is not open", async () => {
    await fireWithout(() => sql("UPDATE work_items SET assignee = NULL WHERE source_ref LIKE 'calendar-series:%'"), /names no agent/);
    for (const table of ["calendar_series", "calendar_occurrences", "work_item_dispatch_schedules"]) sql(`DELETE FROM ${table}`);
    await fireWithout(() => sql("UPDATE work_items SET status = 'executing' WHERE source_ref LIKE 'calendar-series:%' AND status = 'backlog'"), /executing, not backlog/);
  });

  it("when the Todo has moved to a board its person may not write on, and says no board", async () => {
    // The operator's series, its Todo moved to a private board only the other owner is on: Dispatch by hand says 404 there too.
    const one = await fireWithout(() => sql("UPDATE work_items SET department = ? WHERE source_ref LIKE 'calendar-series:%'", s.hiringBoard), /may no longer write to the board/);
    expect(JSON.stringify(events(one.todo, "dispatch_schedule_skipped"))).not.toContain(s.hiringBoard);
    for (const table of ["calendar_series", "calendar_occurrences", "work_item_dispatch_schedules"]) sql(`DELETE FROM ${table}`);
    starts = [];
    // The other owner's series, its Todo moved by the operator onto the operator's personal board and given to the operator's employee.
    const two = await fireWithout(() => sql("UPDATE work_items SET department = ?, assignee = ? WHERE source_ref LIKE 'calendar-series:%'", s.opBoard, s.planner), /may no longer write to the board/, {}, sam);
    expect(JSON.stringify(events(two.todo, "dispatch_schedule_skipped"))).not.toContain(s.opBoard);
  });

  it("when the Todo has been given to the agent of another person, on a board its person may write on", async () => {
    await fireWithout(() => sql("UPDATE work_items SET assignee = ? WHERE source_ref LIKE 'calendar-series:%'", s.planner), /not its repeating Todo's person's own agent/, {}, sam);
  });

  it("when its person has stopped being an active owner, for an agent that is not theirs", async () => {
    // Made while they were an owner, on a board others read, naming the company's employee: a member's calendar starts only their own.
    await fireWithout(() => sql("UPDATE users SET instance_role = 'member' WHERE id = ?", s.other.id), /board member's/,
      { board: "ops", template: { title: "Plan", assignee: "alice", autoStart: true } }, sam);
    sql("UPDATE users SET instance_role = 'owner' WHERE id = ?", s.other.id);
  });

  it("when the agent is no longer of the personal department, or the Todo is no longer on its board", async () => {
    const ownBoard = { board: s.opBoard, template: { title: "Plan", assignee: s.planner, autoStart: true } };
    const file = path.join(process.env.HUNDREDFOLD_HOME!, "org", s.opBoard, `${s.planner}.yaml`);
    const kept = fs.readFileSync(file, "utf-8");
    // Its file moved to another department: it is no longer one of its person's.
    await fireWithout(async () => { fs.mkdirSync(path.join(path.dirname(path.dirname(file)), "ops"), { recursive: true }); fs.rmSync(file); fs.writeFileSync(path.join(path.dirname(path.dirname(file)), "ops", `${s.planner}.yaml`), kept.replace(`department: ${s.opBoard}`, "department: ops")); await w.reloadOrg(h); }, /personal department|not one of its person's/, ownBoard);
    fs.rmSync(path.join(path.dirname(path.dirname(file)), "ops", `${s.planner}.yaml`));
    fs.writeFileSync(file, kept);
    await w.reloadOrg(h);
    for (const table of ["calendar_series", "calendar_occurrences", "work_item_dispatch_schedules"]) sql(`DELETE FROM ${table}`);
    starts = [];
    // The Todo was moved off the personal board: a personal employee is reached by a repeating Todo on its own board and nowhere else.
    await fireWithout(() => sql("UPDATE work_items SET department = 'ops' WHERE source_ref LIKE 'calendar-series:%'"), /one of a person's own agents/, ownBoard);
  });
});

describe("saving one", () => {
  it("needs an agent to start", async () => {
    const reply = await op("POST", "/api/calendar/series", { board: "ops", template: { title: "x", autoStart: true }, rule: { freq: "daily", interval: 1 }, kind: "skippable" });
    expect(reply.status).toBe(400);
    expect(reply.body.error).toMatch(/template.autoStart needs template.assignee/);
    expect((await op("POST", "/api/calendar/series", { board: "ops", template: { title: "x", autoStart: "yes" }, rule: { freq: "daily", interval: 1 }, kind: "skippable" })).status).toBe(400);
  });

  it("on a personal board takes only an agent of that department, else 409 personal_board", async () => {
    const body = (assignee: string) => ({ board: s.opBoard, template: { title: "Plan", assignee, autoStart: true }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0 });
    for (const outside of [s.outsider, s.sams, s.members, s.stray]) {
      const reply = await op("POST", "/api/calendar/series", body(outside));
      expect([outside, reply.status, reply.body.code]).toEqual([outside, 409, "personal_board"]);
    }
    expect((await op("POST", "/api/calendar/series", body(s.planner))).status).toBe(201);
    // The same employees are no trouble for one that starts nobody.
    const quiet = await op("POST", "/api/calendar/series", { ...body(s.planner), template: { title: "Plan", assignee: s.planner } });
    expect(quiet.status).toBe(201);
  });

  it("starts a personal agent on its own board, through the same rules as pressing Dispatch", async () => {
    const created = await make(op, { board: s.opBoard, template: { title: "Plan the day", assignee: s.planner, autoStart: true } });
    expect(pass(at(MONDAY, "08:00")).fired).toBe(1);
    expect(startedIds()).toEqual([todoOf(created.id, MONDAY)]);
    expect(starts[0]!.opts).toMatchObject({ by: { kind: "hook" }, behind: ["nobody"] });
  });

  it("starts the planner the app made for its person, on that person's own board, and no other person's", async () => {
    const asked = await op("POST", "/api/calendar/planner", {});
    expect([201, 409]).toContain(asked.status);
    const planner = (await op("GET", "/api/calendar/settings")).body.planner.employee as string;
    // The one the app made, not the stand-in the world seeds, and the person's own.
    expect(planner).not.toBe(s.planner);
    expect(h.db.prepare("SELECT person FROM personal_employees WHERE employee = ?").pluck().get(planner)).toBe("@operator");
    const created = await make(op, { board: s.opBoard, template: { title: "Plan the day", assignee: planner, autoStart: true } });
    const todo = todoOf(created.id, MONDAY);
    // Its row is listed with the board it is on, as every other row of the calendar is.
    const listed = (await op("GET", "/api/calendar?from=2027-01-04&to=2027-01-11")).body;
    expect(listed.starts).toEqual([{ todoId: todo, title: "Plan the day", employee: planner, at: at(MONDAY, "00:00"), dateOnly: true, board: s.opBoard }]);
    expect(listed.boards.map((board: { slug: string }) => board.slug)).toContain(s.opBoard);
    expect(listed.planner).toBeUndefined();
    expect(pass(at(MONDAY, "08:00")).fired).toBe(1);
    expect(startedIds()).toEqual([todo]);
    expect(starts[0]!.opts).toMatchObject({ by: { kind: "hook" }, behind: ["nobody"] });
    // Another person's planner, named by this person's repeat, is refused at the save.
    const sams = await sam("POST", "/api/calendar/planner", {});
    expect([201, 409]).toContain(sams.status);
    const theirs = (await sam("GET", "/api/calendar/settings")).body.planner.employee as string;
    const refused = await op("POST", "/api/calendar/series", {
      board: s.opBoard, template: { title: "Plan", assignee: theirs, autoStart: true }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0,
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });

  it("is refused for a save that changes only its board, to a personal board whose department its agent is not of", async () => {
    const created = await make(op);
    const moved = await op("PATCH", `/api/calendar/series/${created.id}`, { board: s.opBoard });
    expect([moved.status, moved.body.code ?? moved.body.error]).toEqual([409, "personal_board"]);
    const kept = (await op("GET", "/api/calendar/series")).body.series.find((one: { id: string }) => one.id === created.id);
    expect(kept.board).toBe("ops");
  });

  it("is the operator's to switch on: a member may turn it off and not on", async () => {
    const made = await member("POST", "/api/calendar/series", {
      board: s.memberBoard, template: { title: "Read" }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0,
    });
    expect(made.status, made.text).toBe(201);
    const on = await member("PATCH", `/api/calendar/series/${made.body.series.id}`, { template: { assignee: "alice", autoStart: true } });
    expect(on.status).toBe(400);
    expect(on.body.error).toMatch(/operator's to set/);
  });

  it("is the operator's to switch on even where an agent is already named", async () => {
    const made = await member("POST", "/api/calendar/series", {
      board: s.memberBoard, template: { title: "Read" }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0,
    });
    expect(made.status, made.text).toBe(201);
    h.db.prepare("UPDATE calendar_series SET template = json_set(template, '$.assignee', 'alice') WHERE id = ?").run(made.body.series.id);
    const on = await member("PATCH", `/api/calendar/series/${made.body.series.id}`, { template: { autoStart: true } });
    expect(on.status, on.text).toBe(400);
    expect(on.body.error).toMatch(/autoStart is the operator's to set/);
  });
});

describe("a board member's own employee on their own repeating Todo", () => {
  const series = (body: Record<string, unknown> = {}) => ({
    board: s.memberBoard, template: { title: "Read", assignee: s.members, autoStart: true }, rule: { freq: "daily", interval: 1 }, kind: "skippable",
    startsOn: MONDAY, leadMin: 0, ...body,
  });
  const memberId = (): string => s.member.userId;
  const reasonOf = (todo: string): string | undefined => events(todo, "dispatch_schedule_skipped")[0]?.detail?.reason as string | undefined;
  const state = (id: string) => ((h.db.prepare("SELECT template FROM calendar_series WHERE id = ?").pluck().get(id) as string) && JSON.parse(h.db.prepare("SELECT template FROM calendar_series WHERE id = ?").pluck().get(id) as string));
  afterEach(async () => { await world.asOwner(h, s.op, "DELETE", `/api/people/${memberId()}/employee-allowance`); });

  it("may name their own employee and switch the start on, on their own personal board", async () => {
    const made = await member("POST", "/api/calendar/series", series());
    expect(made.status, made.text).toBe(201);
    expect(made.body.series.template).toMatchObject({ assignee: s.members, autoStart: true });
    // And take it off again, as before.
    const off = await member("PATCH", `/api/calendar/series/${made.body.series.id}`, { template: { assignee: null, autoStart: false } });
    expect(off.status, off.text).toBe(200);
    const back = await member("PATCH", `/api/calendar/series/${made.body.series.id}`, { template: { assignee: s.members, autoStart: true } });
    expect(back.status, back.text).toBe(200);
    expect(state(made.body.series.id)).toMatchObject({ assignee: s.members, autoStart: true });
  });

  it("is refused any other employee in the words it always had: a company one, another person's, the operator's", async () => {
    for (const other of ["alice", s.sams, s.planner]) {
      const made = await member("POST", "/api/calendar/series", series({ template: { title: "Read", assignee: other, autoStart: true } }));
      expect([other, made.status, made.body.error]).toEqual([other, 400, "template.assignee is the operator's to set"]);
      const quiet = await member("POST", "/api/calendar/series", series({ template: { title: "Read", assignee: other } }));
      expect([other, quiet.status, quiet.body.error]).toEqual([other, 400, "template.assignee is the operator's to set"]);
    }
    expect((await member("GET", "/api/calendar/series")).body.series).toEqual([]);
  });

  it("is refused the switch for an employee that was named before: not theirs to turn on", async () => {
    const made = await member("POST", "/api/calendar/series", series({ template: { title: "Read" } }));
    h.db.prepare("UPDATE calendar_series SET template = json_set(template, '$.assignee', ?) WHERE id = ?").run(s.sams, made.body.series.id);
    const on = await member("PATCH", `/api/calendar/series/${made.body.series.id}`, { template: { autoStart: true } });
    expect([on.status, on.body.error]).toEqual([400, "template.autoStart is the operator's to set"]);
  });

  it("is refused the start with no employee to start, and an employee on a board that is not their personal one", async () => {
    const none = await member("POST", "/api/calendar/series", series({ template: { title: "Read", autoStart: true } }));
    expect([none.status, none.body.error]).toEqual([400, expect.stringMatching(/autoStart needs template.assignee/)]);
    const elsewhere = await member("POST", "/api/calendar/series", series({ board: "ops" }));
    expect(elsewhere.status).toBeGreaterThanOrEqual(400);
    const kept = await member("POST", "/api/calendar/series", series());
    expect(kept.status, kept.text).toBe(201);
    const moved = await member("PATCH", `/api/calendar/series/${kept.body.series.id}`, { board: "ops" });
    expect(moved.status).toBeGreaterThanOrEqual(400);
    expect((await member("GET", "/api/calendar/series")).body.series.find((one: { id: string }) => one.id === kept.body.series.id).board).toBe(s.memberBoard);
  });

  it("is unchanged for the operator, who names any employee on a board of theirs", async () => {
    const made = await op("POST", "/api/calendar/series", series({ board: "ops", template: { title: "Read", assignee: "alice", autoStart: true } }));
    expect(made.status, made.text).toBe(201);
  });

  it("starts their employee when it fires, once, for nobody, when their assistants can take the turn", async () => {
    expect((await allowAssistants(memberId())).status).toBe(200);
    const made = await member("POST", "/api/calendar/series", series({ fixedTime: "09:30" }));
    expect(made.status, made.text).toBe(201);
    const todo = todoOf(made.body.series.id, MONDAY);
    expect(pass(at(MONDAY, "09:30")).fired).toBe(1);
    expect(startedIds()).toEqual([todo]);
    expect(starts[0]!.opts).toMatchObject({ by: { kind: "hook", series: `user:${memberId()}` }, behind: ["nobody"] });
    expect(pass(at(MONDAY, "09:31")).fired).toBe(0);
    expect(startedIds()).toEqual([todo]);
  });

  it.each([
    ["their assistants are not turned on", async () => undefined, /not turned on/],
    ["the limit is reached", async () => { await allowAssistants(memberId(), { limitUsd: 0 }); }, /limit/i],
    ["its model is no longer ticked", async () => { await allowAssistants(memberId(), { models: ["opus"] }); }, /model/],
  ])("is refused when %s: the reason is on the Todo, once, and nothing starts", async (_why, stop, words) => {
    const made = await member("POST", "/api/calendar/series", series({ fixedTime: "09:30" }));
    expect(made.status, made.text).toBe(201);
    const todo = todoOf(made.body.series.id, MONDAY);
    await stop();
    pass(at(MONDAY, "09:30"));
    pass(at(MONDAY, "09:31"));
    expect(startedIds()).toEqual([]);
    expect(events(todo, "dispatch_schedule_skipped")).toHaveLength(1);
    expect(reasonOf(todo)).toMatch(words);
    expect(store.getWorkItem(todo)!.status).toBe("backlog");
  });
});

describe("a board member who may write on a shared board", () => {
  let collab: Awaited<ReturnType<BoardHarness["join"]>>;
  let own: string;
  let personal: string;
  const as = (method: string, url: string, body?: unknown) => h.as(collab, method, url, body);
  const shape = (autoStart: boolean) => ({
    board: personal, template: { title: "Read", assignee: own, autoStart }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0,
  });

  beforeAll(async () => {
    collab = await h.join("dana-series@example.test", "collaborator", "ops", "Dana");
    await allowAssistants(collab.userId);
    await w.reloadOrg(h);
    const made = await as("POST", "/api/member/employees", { displayName: "Reader", persona: "Reads.", engine: "claude", model: "sonnet" });
    expect(made.status, made.text).toBe(201);
    own = made.body.employee.name;
    personal = (await as("GET", "/api/member/boards/personal")).body.department;
    expect((await as("PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  }, 60_000);

  it.each([[false], [true]])("cannot carry their own employee to the shared board by moving the repeat (start %s)", async (autoStart) => {
    const made = await as("POST", "/api/calendar/series", shape(autoStart));
    expect(made.status, made.text).toBe(201);
    const moved = await as("PATCH", `/api/calendar/series/${made.body.series.id}`, { board: "ops", confirm: true });
    expect([moved.status, moved.body.error]).toEqual([400, "template.assignee is the operator's to set"]);
    const kept = (await as("GET", "/api/calendar/series")).body.series.find((one: { id: string }) => one.id === made.body.series.id);
    expect(kept.board).toBe(personal);
  });

  it("may move it with the employee taken off, and is refused naming theirs on the shared board", async () => {
    const made = await as("POST", "/api/calendar/series", shape(false));
    const named = await as("POST", "/api/calendar/series", { ...shape(false), board: "ops" });
    expect([named.status, named.body.error]).toEqual([400, "template.assignee is the operator's to set"]);
    const moved = await as("PATCH", `/api/calendar/series/${made.body.series.id}`, { board: "ops", confirm: true, template: { assignee: null } });
    expect(moved.status, moved.text).toBe(200);
    expect(moved.body.series.board).toBe("ops");
  });
});

describe("a chat that may not reach a personal agent", () => {
  const path = (id?: string) => (id ? `/api/calendar/series/${id}` : "/api/calendar/series");
  async function chatBehind(rows: "none" | "unrecorded" | "operator"): Promise<Record<string, string>> {
    const registry = await import("../../sessions/registry.js");
    const identity = await import("../../mcp/identity.js");
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    const { NOTE_NOBODY, startPeople } = await import("../../calendar/privacy/session-people.js");
    const made = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee: "alice" } as never);
    h.db.prepare("DELETE FROM session_people WHERE session_id = ?").run(made.id);
    if (rows === "unrecorded") startPeople(h.db, made.id, ["unrecorded"], NOTE_NOBODY);
    if (rows === "operator") startPeople(h.db, made.id, ["@operator"], NOTE_NOBODY);
    recordRequester(h.db, made.id, { person: "@operator", source: "started", scopeBoard: null });
    return {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: made.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(made.id),
    };
  }
  const asChat = (headers: Record<string, string>, method: string, url: string, body?: unknown) =>
    h.request(method, url, { bearer: true, headers, ...(body === undefined ? {} : { body }) });
  const own = (assignee: string, autoStart = true) => ({
    board: s.opBoard, template: { title: "Plan", assignee, autoStart }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0,
  });

  it("cannot make a repeat that starts a person's own agent: no row, and from before the records, as delegating is refused", async () => {
    for (const rows of ["none", "unrecorded"] as const) {
      const refused = await asChat(await chatBehind(rows), "POST", path(), own(s.planner));
      expect([rows, refused.status, refused.body.code]).toEqual([rows, 409, "personal_employee"]);
    }
    expect((await op("GET", "/api/calendar/series")).body.series).toEqual([]);
    const allowed = await asChat(await chatBehind("operator"), "POST", path(), own(s.planner));
    expect(allowed.status, allowed.text).toBe(201);
  });

  it("cannot switch it on for one, nor change the agent to one", async () => {
    await w.makePersonalEmployee(h, s.opBoard, "@operator", "planner2");
    await w.reloadOrg(h);
    const quiet = await op("POST", path(), own(s.planner, false));
    const starting = await op("POST", path(), own("planner2"));
    expect([quiet.status, starting.status]).toEqual([201, 201]);
    for (const rows of ["none", "unrecorded"] as const) {
      const on = await asChat(await chatBehind(rows), "PATCH", path(quiet.body.series.id), { template: { autoStart: true } });
      expect([rows, on.status, on.body.code]).toEqual([rows, 409, "personal_employee"]);
      const swapped = await asChat(await chatBehind(rows), "PATCH", path(starting.body.series.id), { template: { assignee: s.planner } });
      expect([rows, swapped.status, swapped.body.code]).toEqual([rows, 409, "personal_employee"]);
    }
    expect((await op("GET", "/api/calendar/series")).body.series.find((one: { id: string }) => one.id === quiet.body.series.id).template.autoStart ?? false).toBe(false);
    // The chat that acts for the operator alone may.
    expect((await asChat(await chatBehind("operator"), "PATCH", path(quiet.body.series.id), { template: { autoStart: true } })).status).toBe(200);
  });
});

describe("a board member's calendar", () => {
  it("makes its Todo and starts nobody, whoever gave it the agent, and the member can change the words", async () => {
    const made = await member("POST", "/api/calendar/series", {
      board: s.memberBoard, template: { title: "Read" }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0,
    });
    expect(made.status, made.text).toBe(201);
    const id = made.body.series.id as string;
    // An owner gave it a company employee that starts, as a file edited by hand or an older build could have.
    h.db.prepare("UPDATE calendar_series SET template = json_set(template, '$.assignee', 'alice', '$.autoStart', json('true')) WHERE id = ?").run(id);
    sweep(at("2027-01-05", "08:00"));
    const second = todoOf(id, "2027-01-05");
    pass(at("2027-01-05", "08:01"));
    expect(startedIds()).toEqual([]);
    expect(store.getWorkItem(second)).toMatchObject({ title: "Read", assignee: "alice" });
    expect(events(second, "dispatch_schedule_skipped")[0]!.detail?.reason).toMatch(/board member's/);
    // The member changes the words, and the next one has them.
    expect((await member("PATCH", `/api/calendar/series/${id}`, { template: { title: "Read the new book" } })).status).toBe(200);
    sweep(at("2027-01-06", "08:00"));
    expect(store.getWorkItem(todoOf(id, "2027-01-06"))).toMatchObject({ title: "Read the new book" });
    pass(at("2027-01-06", "08:01"));
    expect(startedIds()).toEqual([]);
  });

  it("makes its Todo and starts nobody for an owner made a member, whatever company agent it named before", async () => {
    const created = await make(sam, { board: "ops", template: { title: "Plan", assignee: "alice", autoStart: true }, fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    h.db.prepare("UPDATE users SET instance_role = 'member' WHERE id = ?").run(s.other.id);
    try {
      pass(at(MONDAY, "09:30"));
      expect(startedIds()).toEqual([]);
      expect(events(todo, "dispatch_schedule_skipped")).toHaveLength(1);
      expect(store.getWorkItem(todo)!.status).toBe("backlog");
    } finally {
      h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(s.other.id);
    }
  });

  it("starts the agent of an owner made a member, now a member's own, for them alone (held, as every one of theirs is)", async () => {
    const created = await make(sam, { board: s.otherBoard, template: { title: "Plan", assignee: s.sams, autoStart: true }, fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    h.db.prepare("UPDATE users SET instance_role = 'member' WHERE id = ?").run(s.other.id);
    await allowAssistants(s.other.id);
    try {
      pass(at(MONDAY, "09:30"));
      expect(startedIds()).toEqual([todo]);
      expect(starts[0]!.opts).toMatchObject({ by: { kind: "hook", series: s.other.slot }, behind: ["nobody"] });
    } finally {
      h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(s.other.id);
    }
  });
});

describe("changing the series", () => {
  const patch = (id: string, body: Record<string, unknown>) => op("PATCH", `/api/calendar/series/${id}`, body);

  it("moves what has not been started to the new time and the new agent, and leaves a started one alone", async () => {
    w.writeEmployee("ops", "bob");
    await w.reloadOrg(h);
    const created = await make(op, { fixedTime: "09:30" });
    const first = todoOf(created.id, MONDAY);
    pass(at(MONDAY, "09:30"));
    sweep(at("2027-01-05", "08:00"));
    const second = todoOf(created.id, "2027-01-05");
    expect(armOf(second)?.at).toBe(at("2027-01-05", "09:30"));
    expect((await patch(created.id, { fixedTime: "10:15", template: { assignee: "bob" } })).status).toBe(200);
    expect(armOf(second)?.at).toBe(at("2027-01-05", "10:15"));
    expect(store.getWorkItem(second)).toMatchObject({ assignee: "bob" });
    expect(store.getWorkItem(first)).toMatchObject({ assignee: "alice" });
    expect(armOf(first)).toBeUndefined();
    expect(events(first, "dispatch_scheduled").length).toBe(1);
    pass(at("2027-01-05", "10:15"));
    expect(startedIds()).toEqual([first, second]);
  });

  it("takes back what it armed when the switch goes off, and arms again when it is turned back on", async () => {
    const created = await make(op, { fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    expect((await patch(created.id, { template: { autoStart: false } })).status).toBe(200);
    expect(armOf(todo)).toBeUndefined();
    expect(events(todo, "dispatch_schedule_cancelled")[0]!.detail).toMatchObject({ reason: expect.stringContaining("no longer starts") });
    expect((await patch(created.id, { template: { autoStart: true } })).status).toBe(200);
    expect(armOf(todo)?.armedBy).toBe(`series:${created.id}`);
    pass(at(MONDAY, "09:30"));
    expect(startedIds()).toEqual([todo]);
  });

  it("takes back what it armed when the series is paused or deleted", async () => {
    const created = await make(op, { fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    expect((await patch(created.id, { paused: true })).status).toBe(200);
    expect(armOf(todo)).toBeUndefined();
    expect((await patch(created.id, { paused: false })).status).toBe(200);
    expect(armOf(todo)).toBeDefined();
    expect((await op("DELETE", `/api/calendar/series/${created.id}`)).status).toBe(200);
    expect(armOf(todo)).toBeUndefined();
  });

  /** A repeat with three open Todos (a must-do keeps its past days open), each armed for 09:30, with the clock back on the first morning. */
  async function threeOpen() {
    w.writeEmployee("ops", "bob");
    w.writeEmployee("ops", "carol");
    await w.reloadOrg(h);
    const created = await make(op, { fixedTime: "09:30", kind: "must_do", stackLimit: 20 });
    sweep(at("2027-01-05", "08:00"));
    sweep(at("2027-01-06", "08:00"));
    const [first, second, third] = [MONDAY, "2027-01-05", "2027-01-06"].map((day) => todoOf(created.id, day)!);
    for (const id of [first, second, third]) expect(armOf(id)?.armedBy).toBe(`series:${created.id}`);
    // Back at the first morning, so that a time they are changed to is still to come (a change starts nothing that has come).
    vi.setSystemTime(new Date(at(MONDAY, "08:00")));
    return { created, first: first!, second: second!, third: third! };
  }
  const startOf = (id: string) => store.getWorkItem(id)?.startAt;

  it("does not replace a dispatch somebody set by hand on one, and leaves its time and agent as they are", async () => {
    const { created, first, second } = await threeOpen();
    schedule.armDispatchSchedule(h.db, first, "operator", null);
    expect((await patch(created.id, { fixedTime: "11:00", template: { assignee: "bob" } })).status).toBe(200);
    expect(armOf(first)?.armedBy).toBe("operator");
    expect(startOf(first)).toBe(at(MONDAY, "09:30"));
    expect(store.getWorkItem(first)).toMatchObject({ assignee: "alice" });
    expect(events(first, "dispatch_scheduled")).toHaveLength(1);
    // The next one, which nobody touched, follows.
    expect(armOf(second)).toMatchObject({ armedBy: `series:${created.id}`, at: at("2027-01-05", "11:00") });
  });

  it("does not bring back a start somebody cancelled, nor move its time", async () => {
    const { created, first, second } = await threeOpen();
    const routes = await import("../../gateway/dispatch-schedule-routes.js");
    routes.cancelScheduledDispatch(store.getWorkItem(first)!, "operator");
    expect((await patch(created.id, { fixedTime: "11:00" })).status).toBe(200);
    expect(armOf(first)).toBeUndefined();
    expect(startOf(first)).toBe(at(MONDAY, "09:30"));
    expect(armOf(second)?.at).toBe(at("2027-01-05", "11:00"));
  });

  it("still moves one that was closed and had its close undone: nobody cancelled its start", async () => {
    const created = await make(op, { fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    expect((await op("PUT", `/api/work-items/${todo}/status`, { status: "done" })).status).toBe(200);
    expect(armOf(todo)).toBeUndefined();
    expect((await op("PUT", `/api/work-items/${todo}/status`, { status: "backlog", undoClose: true })).status).toBe(200);
    expect(armOf(todo)).toMatchObject({ armedBy: `series:${created.id}`, at: at(MONDAY, "09:30") });
    expect((await patch(created.id, { fixedTime: "11:00" })).status).toBe(200);
    expect(armOf(todo)?.at).toBe(at(MONDAY, "11:00"));
  });

  it("does not move a start date somebody changed, and keeps it armed for that date", async () => {
    const { created, third } = await threeOpen();
    const { writeWorkItemStartAt } = await import("../../work-items/start-date.js");
    writeWorkItemStartAt(h.db, third, at("2027-01-06", "16:00"));
    expect((await patch(created.id, { fixedTime: "11:00" })).status).toBe(200);
    expect(startOf(third)).toBe(at("2027-01-06", "16:00"));
    expect(armOf(third)).toMatchObject({ armedBy: `series:${created.id}`, at: at("2027-01-06", "16:00") });
  });

  it("does not hand a Todo to a new agent when somebody had already given it to another", async () => {
    const { created, second, third } = await threeOpen();
    store.updateWorkItem(third, { assignee: "bob" }, "operator");
    expect((await patch(created.id, { template: { assignee: "carol" } })).status).toBe(200);
    expect(store.getWorkItem(third)).toMatchObject({ assignee: "bob" });
    expect(store.getWorkItem(second)).toMatchObject({ assignee: "carol" });
  });

  it("leaves a Todo that is no longer open as it is: no new time, no new arm", async () => {
    const { created, second } = await threeOpen();
    // Started by hand: pressing Dispatch took the arm, and the Todo is under way.
    schedule.disarmDispatchSchedule(h.db, second);
    h.db.prepare("UPDATE work_items SET status = 'executing' WHERE id = ?").run(second);
    expect((await patch(created.id, { fixedTime: "11:00" })).status).toBe(200);
    expect(armOf(second)).toBeUndefined();
    expect(startOf(second)).toBe(at("2027-01-05", "09:30"));
  });
});

describe("switching it on and off for Todos already made", () => {
  const patch = (id: string, body: Record<string, unknown>) => op("PATCH", `/api/calendar/series/${id}`, body);
  const scheduleOf = async (todo: string) => (await op("GET", `/api/work-items/${todo}/schedule`)).body as { autoSchedule: boolean; fixedStart: string | null };
  const blocksOf = async (todo: string) =>
    ((await op("GET", "/api/calendar?from=2027-01-04&to=2027-01-11")).body.blocks as Array<{ todoId: string; source: string }>).filter((block) => block.todoId === todo);
  const switchTo = (id: string, on: boolean) => patch(id, { template: { autoStart: on } });
  const timeOf = (todo: string) => ({ ...(store.getWorkItem(todo) ? { start: store.getWorkItem(todo)!.startAt } : {}) });

  it("takes the time of one with a set time, and gives it back: no fixed time, no block, no auto-schedule while it starts", async () => {
    const created = await make(op, { fixedTime: "09:30", template: { title: "Standup", assignee: "alice", estimateMin: 60 } });
    const todo = todoOf(created.id, MONDAY);
    expect(await scheduleOf(todo)).toMatchObject({ autoSchedule: false, fixedStart: at(MONDAY, "09:30") });
    expect((await blocksOf(todo)).map((block) => block.source)).toEqual(["fixed"]);
    for (let round = 0; round < 2; round++) {
      expect((await switchTo(created.id, true)).status).toBe(200);
      expect(await scheduleOf(todo)).toMatchObject({ autoSchedule: false, fixedStart: null });
      expect(await blocksOf(todo)).toEqual([]);
      expect(armOf(todo)).toMatchObject({ armedBy: `series:${created.id}`, at: at(MONDAY, "09:30") });
      expect((await switchTo(created.id, false)).status).toBe(200);
      expect(await scheduleOf(todo)).toMatchObject({ autoSchedule: false, fixedStart: at(MONDAY, "09:30") });
      expect((await blocksOf(todo)).map((block) => block.source)).toEqual(["fixed"]);
      expect(armOf(todo)).toBeUndefined();
    }
  });

  it("takes the time of one planned over its day, and gives it back to the planner", async () => {
    const created = await make(op, { leadMin: 1440, template: { title: "Standup", assignee: "alice", estimateMin: 60, autoStart: true } });
    const tomorrow = todoOf(created.id, "2027-01-05");
    expect((await scheduleOf(tomorrow)).autoSchedule).toBe(false);
    expect((await switchTo(created.id, false)).status).toBe(200);
    expect(await scheduleOf(tomorrow)).toMatchObject({ autoSchedule: true, fixedStart: null });
    for (let round = 0; round < 2; round++) {
      expect((await switchTo(created.id, true)).status).toBe(200);
      expect(await scheduleOf(tomorrow)).toMatchObject({ autoSchedule: false, fixedStart: null });
      expect(armOf(tomorrow)).toMatchObject({ armedBy: `series:${created.id}`, at: at("2027-01-05", "00:00") });
      expect((await switchTo(created.id, false)).status).toBe(200);
      expect(await scheduleOf(tomorrow)).toMatchObject({ autoSchedule: true, fixedStart: null });
      expect(armOf(tomorrow)).toBeUndefined();
    }
  });

  it("gives the time back on switching off, whatever became of its start", async () => {
    const created = await make(op, { fixedTime: "09:30", template: { title: "Standup", assignee: "alice", estimateMin: 60, autoStart: true } });
    const todo = todoOf(created.id, MONDAY);
    const routes = await import("../../gateway/dispatch-schedule-routes.js");
    routes.cancelScheduledDispatch(store.getWorkItem(todo)!, "operator");
    expect(await scheduleOf(todo)).toMatchObject({ fixedStart: null });
    expect((await switchTo(created.id, false)).status).toBe(200);
    expect(await scheduleOf(todo)).toMatchObject({ autoSchedule: false, fixedStart: at(MONDAY, "09:30") });
  });

  it("keeps the time of a Todo whose start somebody cancelled when the switch is turned on again", async () => {
    const created = await make(op, { fixedTime: "09:30", template: { title: "Standup", assignee: "alice", estimateMin: 60, autoStart: true } });
    const todo = todoOf(created.id, MONDAY);
    const routes = await import("../../gateway/dispatch-schedule-routes.js");
    routes.cancelScheduledDispatch(store.getWorkItem(todo)!, "operator");
    expect((await switchTo(created.id, false)).status).toBe(200);
    expect((await switchTo(created.id, true)).status).toBe(200);
    // A start somebody cancelled is theirs: switching on takes no block from it, and starts nobody.
    expect(await scheduleOf(todo)).toMatchObject({ fixedStart: at(MONDAY, "09:30") });
    expect((await blocksOf(todo)).map((block) => block.source)).toEqual(["fixed"]);
    expect(armOf(todo)).toBeUndefined();
  });

  it("leaves a block somebody pinned, and a time somebody set by hand, as theirs", async () => {
    const created = await make(op, { leadMin: 1440, template: { title: "Standup", assignee: "alice", estimateMin: 60 } });
    const [pinnedTodo, handTodo] = [todoOf(created.id, MONDAY), todoOf(created.id, "2027-01-05")];
    const pinned = await op("POST", "/api/calendar/blocks", { todoId: pinnedTodo, start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") });
    expect(pinned.status, pinned.text).toBe(201);
    const version = (await scheduleOf(handTodo) as unknown as { version: number }).version;
    const hand = await op("PATCH", `/api/work-items/${handTodo}/schedule`, { fixedStart: at("2027-01-05", "15:00"), fixedDurationMin: 60, expectedVersion: version });
    expect(hand.status, hand.text).toBe(200);
    expect((await switchTo(created.id, true)).status).toBe(200);
    expect((await scheduleOf(pinnedTodo)).autoSchedule).toBe(true);
    expect((await blocksOf(pinnedTodo)).length).toBeGreaterThan(0);
    expect(await scheduleOf(handTodo)).toMatchObject({ fixedStart: at("2027-01-05", "15:00") });
  });

  it("starts nobody at the moment of the change, for a start that has come: a time gone by, or a day begun", async () => {
    const created = await make(op, { kind: "must_do", stackLimit: 5, fixedTime: "07:00", template: { title: "Standup", assignee: "alice" } });
    sweep(at("2027-01-06", "12:00"));
    const [mon, tue, wed] = [MONDAY, "2027-01-05", "2027-01-06"].map((day) => todoOf(created.id, day));
    expect((await switchTo(created.id, true)).status).toBe(200);
    for (const todo of [mon, tue, wed]) {
      expect(armOf(todo)).toBeUndefined();
      expect(store.getWorkItem(todo)).toMatchObject({ status: "backlog" });
      expect(events(todo, "dispatch_schedule_skipped").map((event) => event.detail?.reason)).toEqual([expect.stringMatching(/press Dispatch/)]);
    }
    expect(pass(at("2027-01-06", "12:01")).fired).toBe(0);
    expect(startedIds()).toEqual([]);
    // Saying it twice is not done: the same save again adds nothing.
    expect((await patch(created.id, { template: { title: "Standup again" } })).status).toBe(200);
    expect(events(wed, "dispatch_schedule_skipped")).toHaveLength(1);
    // A start still to come is armed by a later change, and starts then and not before; the ones that have come stay open.
    expect((await patch(created.id, { fixedTime: "18:00" })).status).toBe(200);
    expect(armOf(wed)).toMatchObject({ armedBy: `series:${created.id}`, at: at("2027-01-06", "18:00") });
    expect(armOf(mon)).toBeUndefined();
    expect(pass(at("2027-01-06", "18:01")).fired).toBe(1);
    expect(startedIds()).toEqual([wed]);
  });

  it("starts nobody on unpausing after its time went by, and starts the next one at its time", async () => {
    const created = await make(op, { fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    expect((await patch(created.id, { paused: true })).status).toBe(200);
    vi.setSystemTime(new Date(at(MONDAY, "15:00")));
    expect((await patch(created.id, { paused: false })).status).toBe(200);
    expect(armOf(todo)).toBeUndefined();
    expect(pass(at(MONDAY, "15:01")).fired).toBe(0);
    expect(events(todo, "dispatch_schedule_skipped")).toHaveLength(1);
    sweep(at("2027-01-05", "08:00"));
    expect(armOf(todoOf(created.id, "2027-01-05"))?.at).toBe(at("2027-01-05", "09:30"));
    expect(pass(at("2027-01-05", "09:31")).fired).toBe(1);
  });

  it("starts nobody for a Todo a save makes whose start has come, and says why on it", async () => {
    const created = await make(op, { paused: true });
    expect(created.occurrences).toEqual([]);
    vi.setSystemTime(new Date(at(MONDAY, "15:00")));
    expect((await patch(created.id, { paused: false })).status).toBe(200);
    const todo = todoOf(created.id, MONDAY);
    expect(armOf(todo)).toBeUndefined();
    expect(pass(at(MONDAY, "15:01")).fired).toBe(0);
    expect(events(todo, "dispatch_schedule_skipped")[0]?.detail).toMatchObject({ afterChange: true });
  });

  it("moves to a time still to come and arms it, after having been left open", async () => {
    const created = await make(op, { fixedTime: "07:00" });
    const todo = todoOf(created.id, MONDAY);
    // Armed at 07:00 and the clock is 08:00: a change that moves it to 06:00 is no start now, and takes the old arm back.
    expect((await patch(created.id, { fixedTime: "06:00" })).status).toBe(200);
    expect(armOf(todo)).toBeUndefined();
    expect(events(todo, "dispatch_schedule_skipped")).toHaveLength(1);
    expect((await patch(created.id, { fixedTime: "10:00" })).status).toBe(200);
    expect(armOf(todo)?.at).toBe(at(MONDAY, "10:00"));
    expect(timeOf(todo).start).toBe(at(MONDAY, "10:00"));
  });
});

describe("what today's series editor sends", () => {
  const patch = (id: string, body: Record<string, unknown>) => op("PATCH", `/api/calendar/series/${id}`, body);
  /** The body `seriesInput` (the web editor's form) makes: the template carries only its title and estimate, and nobody when it was taken off. */
  const editorBody = (title: string, unassign = false): Record<string, unknown> => ({
    board: "ops", template: { title, estimateMin: null, ...(unassign ? { assignee: null } : {}) }, rule: { freq: "daily", interval: 1 },
    fixedTime: "09:30", kind: "skippable", startsOn: MONDAY, endsOn: null, paused: false,
  });

  it("keeps the switch, the agent and the armed starts when only its words change", async () => {
    const created = await make(op, { fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    const saved = await patch(created.id, editorBody("Daily standup, renamed"));
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.series.template).toMatchObject({ title: "Daily standup, renamed", assignee: "alice", autoStart: true });
    expect(armOf(todo)).toMatchObject({ armedBy: `series:${created.id}`, at: at(MONDAY, "09:30") });
    expect(pass(at(MONDAY, "09:30")).fired).toBe(1);
    expect(startedIds()).toEqual([todo]);
  });

  it("answers clearly, and changes nothing, when it hands the Todos to nobody while they start an agent", async () => {
    const created = await make(op, { fixedTime: "09:30" });
    const todo = todoOf(created.id, MONDAY);
    const refused = await patch(created.id, editorBody("Daily standup", true));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/autoStart needs template\.assignee.*switch autoStart off/is);
    const read = (await op("GET", "/api/calendar/series")).body.series.find((one: { id: string }) => one.id === created.id);
    expect(read.template).toMatchObject({ assignee: "alice", autoStart: true });
    expect(armOf(todo)?.armedBy).toBe(`series:${created.id}`);
    // With the switch taken off in the same save, it goes through, and takes the starts back.
    const both = await patch(created.id, { ...editorBody("Daily standup", true), template: { title: "Daily standup", estimateMin: null, assignee: null, autoStart: false } });
    expect(both.status, both.text).toBe(200);
    expect(armOf(todo)).toBeUndefined();
    expect(both.body.series.template.assignee ?? null).toBeNull();
  });
});

describe("an upgraded home", () => {
  it("changes nothing for a repeat that starts nobody, and starts nobody new", async () => {
    const created = await make(op, { template: { title: "Water the plants", estimateMin: 15 } });
    sweep(at("2027-01-05", "08:00"));
    expect(h.db.prepare("SELECT COUNT(*) FROM work_item_dispatch_schedules").pluck().get()).toBe(0);
    const todo = todoOf(created.id, MONDAY);
    expect((await op("GET", `/api/work-items/${todo}/schedule`)).body).toMatchObject({ autoSchedule: true, fixedStart: null });
    expect(pass(at("2027-01-05", "12:00")).fired).toBe(0);
    expect(startedIds()).toEqual([]);
    // A series saved before the switch existed carries no `autoStart` in its template, and is saved again as it is.
    const before = h.db.prepare("SELECT template FROM calendar_series WHERE id = ?").pluck().get(created.id) as string;
    expect(JSON.parse(before)).not.toHaveProperty("autoStart");
    expect((await op("PATCH", `/api/calendar/series/${created.id}`, { template: { title: "Water the plants" } })).status).toBe(200);
    expect(JSON.parse(h.db.prepare("SELECT template FROM calendar_series WHERE id = ?").pluck().get(created.id) as string)).not.toHaveProperty("autoStart");
  });
});
