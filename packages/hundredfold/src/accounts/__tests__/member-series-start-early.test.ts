import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-series-early-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));
vi.mock("../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../shared/paths.js")>()),
  TEMPLATE_DIR: new URL("../../../template", import.meta.url).pathname,
}));
vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * A board member's repeating Todo that starts their own employee makes each Todo with a start date (its day) and, to start the employee on
 * it, an arm for that day. Before its day the member has what the operator has: Start on the Todo means now (and takes the arm and the date
 * with it), and the start date can be cleared. Both only on their own personal board, and a start asks the allowance as any start does.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let store: typeof import("../../work-items/store.js");
let schedule: typeof import("../../work-items/dispatch-schedule.js");
let cleo: Member;
let employee: string;
let board: string;
let seriesId: string;

const allow = (body: Record<string, unknown> = {}) =>
  world.asOwner(h, s.op, "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"], ...body });
const todo = (id: string) => store.getWorkItem(id)!;
const events = (id: string, kind: string) => store.listWorkItemEvents(id).filter((event) => event.kind === kind);
const sessionsOf = (): number => h.db.prepare("SELECT COUNT(*) FROM sessions WHERE employee = ?").pluck().get(employee) as number;

/** A Todo of the repeat whose day is still to come: made ahead, with its start date and its arm. */
function nextTodo(skip = 0): string {
  const today = new Date().toISOString().slice(0, 10);
  const rows = h.db.prepare("SELECT todo_id AS id FROM calendar_occurrences WHERE series_id = ? AND period_start > ? ORDER BY period_start").all(seriesId, today) as Array<{ id: string }>;
  const row = rows[skip];
  if (!row) throw new Error("the repeat made no Todo ahead of its day");
  expect(schedule.armedDispatchOf(h.db, row.id), "armed for its day").toBeDefined();
  return row.id;
}

beforeAll(async () => {
  world = await import("./operator-world.js");
  const w = await import("./personal-world.js");
  const gate = await import("../../sessions/held/version-gate.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  store = await import("../../work-items/store.js");
  schedule = await import("../../work-items/dispatch-schedule.js");
  gate.writeGate("claude", "9.9.9", "passed");
  cleo = await h.join("cleo-early@example.test", "viewer", "ops", "Cleo");
  await allow();
  await w.reloadOrg(h);
  const made = await h.as(cleo, "POST", "/api/member/employees", { displayName: "Planner", persona: "Plans my week.", engine: "claude", model: "sonnet" });
  expect(made.status, made.text).toBe(201);
  employee = made.body.employee.name;
  board = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department;
  expect((await h.as(cleo, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  const series = await h.as(cleo, "POST", "/api/calendar/series", {
    board, template: { title: "Water the plants", assignee: employee, autoStart: true }, rule: { freq: "daily", interval: 1 }, kind: "skippable",
    startsOn: new Date().toISOString().slice(0, 10), leadMin: 6 * 24 * 60,
  });
  expect(series.status, series.text).toBe(201);
  seriesId = series.body.series.id;
}, 120_000);
afterAll(async () => { await h?.close(); });

describe("starting the next Todo of a repeat before its day", () => {
  it("starts their employee now, takes the arm and the start date with it, and says so on the Todo", async () => {
    const id = nextTodo();
    expect(todo(id).startAt).not.toBeNull();
    const reply = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
    expect(reply.status, reply.text).toBeLessThan(300);
    expect(JSON.stringify(reply.body)).not.toMatch(/sessionId/);
    expect(schedule.armedDispatchOf(h.db, id)).toBeUndefined();
    expect(todo(id)).toMatchObject({ status: "executing", startAt: null });
    expect(events(id, "dispatch_schedule_cancelled")[0]!.detail).toMatchObject({ reason: "dispatched now" });
    expect(sessionsOf()).toBe(1);
  });

  it("is refused at the limit, as any start is, and leaves the arm and the date as they were", async () => {
    const id = nextTodo(1);
    const was = todo(id).startAt;
    await allow({ limitUsd: 0 });
    try {
      const reply = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
      expect([reply.status, reply.body.code], reply.text).toEqual([409, "limit"]);
    } finally {
      await allow();
    }
    expect(schedule.armedDispatchOf(h.db, id)).toBeDefined();
    expect(todo(id)).toMatchObject({ status: "backlog", startAt: was });
    expect(events(id, "dispatch_schedule_cancelled")).toHaveLength(0);
  });

  it("holds a start date nobody armed, as it does the operator's press: it is cleared first", async () => {
    const id = nextTodo(1);
    schedule.disarmDispatchSchedule(h.db, id);
    const reply = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
    expect([reply.status, reply.body.code], reply.text).toEqual([409, "TODO_START_DATE_AHEAD"]);
    const cleared = await h.as(cleo, "PATCH", `/api/member/todos/${id}`, { startAt: null, expectedVersion: todo(id).version });
    expect(cleared.status, cleared.text).toBe(200);
    const started = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
    expect(started.status, started.text).toBeLessThan(300);
  });
});

describe("clearing the start date of a Todo of a repeat", () => {
  it("takes the date and the arm, with a line on the Todo, and starts nothing", async () => {
    const id = nextTodo(2);
    const before = sessionsOf();
    const reply = await h.as(cleo, "PATCH", `/api/member/todos/${id}`, { startAt: null, expectedVersion: todo(id).version });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.workItem.startAt).toBeNull();
    expect(schedule.armedDispatchOf(h.db, id)).toBeUndefined();
    expect(events(id, "dispatch_schedule_cancelled")[0]!.detail).toMatchObject({ reason: "start date cleared" });
    expect(todo(id).status).toBe("backlog");
    expect(sessionsOf()).toBe(before);
  });

  it("does not set one: that is the operator's, with the same words as any member edit of it", async () => {
    const id = nextTodo(3);
    const reply = await h.as(cleo, "PATCH", `/api/member/todos/${id}`, { startAt: "2999-01-01T00:00:00.000Z", expectedVersion: todo(id).version });
    expect(reply.status).toBe(403);
    expect(reply.body.error).toMatch(/only be set by the operator/);
    expect(todo(id).startAt).not.toBeNull();
    expect(schedule.armedDispatchOf(h.db, id)).toBeDefined();
  });

  it("is refused for a Todo that is not on their own personal board", async () => {
    const collab = await h.join("dana-early@example.test", "collaborator", "ops", "Dana");
    const made = await h.as(collab, "POST", "/api/member/boards/ops/todos", { title: "Shared" });
    expect(made.status, made.text).toBe(201);
    const id = made.body.workItem.id as string;
    h.db.prepare("INSERT OR REPLACE INTO work_item_start_dates (work_item_id, start_at) VALUES (?, ?)").run(id, "2999-01-01T00:00:00.000Z");
    const reply = await h.as(collab, "PATCH", `/api/member/todos/${id}`, { startAt: null, expectedVersion: todo(id).version });
    expect([reply.status, reply.body.code]).toEqual([403, "todo_not_member_editable"]);
    expect(todo(id).startAt).toBe("2999-01-01T00:00:00.000Z");
  });

  it("is refused to a viewer of the board", async () => {
    const id = nextTodo(4);
    const viewer = await h.join("vic-early@example.test", "viewer", "ops", "Vic");
    const reply = await h.as(viewer, "PATCH", `/api/member/todos/${id}`, { startAt: null, expectedVersion: 1 });
    expect([403, 404]).toContain(reply.status);
    expect(todo(id).startAt).not.toBeNull();
  });
});
