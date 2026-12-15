import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, contextOf, emptyRuns, fireRun, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, blocksOf, call, emptyCalendar, expectStatus, MONDAY, planned, schedule, settle } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";

/**
 * Hooks and loops, through the routes an employee's tools call. A session's writes are recorded under its employee's
 * name, the placer's and a run's under their own: none of that may hide the hook that is behind them.
 */

const spawnMock = vi.fn();
vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: (...args: unknown[]) => spawnMock(...args) }));
vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

let h: RunsHarness;
let hookConfig: unknown[] = [];
let stopHooks: () => void;
let stopBoardHooks: () => void;

beforeAll(async () => {
  h = await startRuns();
  const getConfig = h.context.getConfig;
  (h.context as { getConfig: () => unknown }).getConfig = () => ({ ...getConfig(), hooks: hookConfig });
  const board = await import("../../board-hooks/dispatcher.js");
  board.installBoardHooks(h.context);
  stopBoardHooks = board.stopBoardHooks;
  stopHooks = (await import("../hooks/dispatcher.js")).installCalendarHooks(h.context, { onExternalChanges: () => () => undefined });
}, 60_000);
afterAll(async () => {
  stopHooks?.();
  stopBoardHooks?.();
  await stopRuns(h);
});
beforeEach(async () => {
  hookConfig = [];
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  await settle();
  h.db.exec("DELETE FROM calendar_hook_runs; DELETE FROM board_hook_runs");
  spawnMock.mockReset();
  spawnMock.mockImplementation(async (_context: unknown, input: { provenance: { source: string; sourceRef: string }; employee?: string }) => ({
    ok: true, dispatched: true,
    session: h.registry.createSession({ engine: "claude", source: input.provenance.source, sourceRef: input.provenance.sourceRef, sessionKey: input.provenance.sourceRef, employee: input.employee } as never),
  }));
});

const hook = (event: string | string[], name = "self") => ({ name, event, action: { spawn: { employee: "route-worker", prompt: "{{event}}" } } });
/** The session the hook's last firing started, as its tools call. */
const asHookSession = async () => asSession(((await spawnMock.mock.results.at(-1)!.value) as { session: { id: string } }).session.id);
const statuses = (table: "calendar_hook_runs" | "board_hook_runs") =>
  h.db.prepare(`SELECT status FROM ${table} ORDER BY rowid`).pluck().all() as string[];

/** A Todo with an estimate nobody confirmed, and its block. */
async function guessed(title = "guessed") {
  const id = await planned(title, {});
  await settle();
  return id;
}

async function scheduleAs(id: string, fields: Record<string, unknown>, headers: Record<string, string>) {
  const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
  return expectStatus(call("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, ...fields }, headers), 200);
}
async function editAs(id: string, fields: Record<string, unknown>, headers?: Record<string, string>) {
  const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
  return expectStatus(call("PATCH", `/api/work-items/${id}`, { expectedVersion: version, ...fields }, headers), 200);
}

describe("what a hook's session writes as an employee does not fire the hook again", () => {
  it("when it moves a work block", async () => {
    const [block] = await blocksOf(await guessed());
    hookConfig = [hook("calendar.block_changed")];
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: true }), 200);
    await settle();
    expect(statuses("calendar_hook_runs")).toEqual(["ok"]);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { start: at(MONDAY, "13:00") }, await asHookSession()), 200);
    await settle();
    expect(statuses("calendar_hook_runs")).toEqual(["ok", "suppressed"]);
  });

  it("when it puts busy time on the calendar", async () => {
    hookConfig = [hook("calendar.busy_changed")];
    const busy = (title: string, hour: string) => ({ owner: "@operator", title, start: at(MONDAY, `${hour}:00`), end: at(MONDAY, `${hour}:30`) });
    await expectStatus(call("POST", "/api/calendar/busy", busy("Dentist", "10")), 201);
    await settle();
    await expectStatus(call("POST", "/api/calendar/busy", busy("Travel", "11"), await asHookSession()), 201);
    await settle();
    expect(statuses("calendar_hook_runs")).toEqual(["ok", "suppressed"]);
  });

  it("when it edits a Todo's scheduling, by either route, and the hook is told which employee did", async () => {
    const id = await guessed();
    hookConfig = [hook("todo.scheduling_changed")];
    await schedule(id, { estimateMin: 45 });
    await settle();
    await scheduleAs(id, { estimateMin: 50 }, await asHookSession());
    await editAs(id, { dueAt: at(MONDAY, "18:00") }, await asHookSession());
    await settle();
    expect(statuses("board_hook_runs")).toEqual(["ok", "suppressed", "suppressed"]);
    const actors = h.db.prepare("SELECT payload FROM board_hook_runs ORDER BY rowid").pluck().all().map((row) => JSON.parse(row as string).actor);
    expect(actors[1]).toMatchObject({ kind: "employee", employee: "route-worker", sessionId: expect.any(String) });
  });

  it("when it takes a change back, to a block or to a Todo's scheduling", async () => {
    const id = await guessed();
    const [block] = await blocksOf(id);
    const undoLast = async (entity: string) => {
      const change = h.db.prepare("SELECT id FROM calendar_changes WHERE entity = ? ORDER BY rowid DESC LIMIT 1").pluck().get(entity);
      await expectStatus(call("POST", `/api/calendar/changes/${change}/undo`, {}, await asHookSession()), 200);
      await settle();
    };
    hookConfig = [hook("calendar.block_changed")];
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: true }), 200);
    await settle();
    await undoLast("block");
    expect(statuses("calendar_hook_runs")).toEqual(["ok", "suppressed"]);
    hookConfig = [hook("todo.scheduling_changed")];
    await schedule(id, { estimateMin: 45 });
    await settle();
    await undoLast("todo_schedule");
    expect(statuses("board_hook_runs")).toEqual(["ok", "suppressed"]);
  });
});

describe("what follows by itself from a hook's session is that session's doing", () => {
  it("a Todo leaving the at-risk list when the placer settles its edit", async () => {
    const id = await planned("too much", { estimateMin: 600 });
    await settle();
    hookConfig = [hook("calendar.at_risk_changed")];
    await editAs(id, { dueAt: at(MONDAY, "18:00") });
    await settle();
    expect(statuses("calendar_hook_runs")).toEqual(["ok"]);
    await editAs(id, { dueAt: at("2027-01-08", "18:00") }, await asHookSession());
    await settle();
    expect(statuses("calendar_hook_runs")).toEqual(["ok", "suppressed"]);
    // The next change is a person's, and is told.
    await editAs(id, { dueAt: at(MONDAY, "18:00") });
    await settle();
    expect(statuses("calendar_hook_runs")).toEqual(["ok", "suppressed", "ok"]);
  });

  it("what a scheduler run does because of its edit, to blocks and to estimates", async () => {
    const id = await guessed();
    hookConfig = [hook(["calendar.block_changed", "todo.scheduling_changed"])];
    const [block] = await blocksOf(id);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: true }), 200);
    await settle();
    const headers = await asHookSession();
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: false }, headers), 200);
    await scheduleAs(id, { minChunkMin: 15 }, headers);
    await settle();
    const before = spawnMock.mock.calls.length;
    const run = await fireRun(h);
    await contextOf(run.sessionId);
    const [now] = await blocksOf(id);
    const reply = await submitAs(run.sessionId, { summary: "Planned.", changes: [
      { op: "estimate", todoId: id, estimateMin: 45, why: "Looks bigger" },
      { op: "move", todoId: id, blockId: now!.id, start: at(MONDAY, "14:00"), end: at(MONDAY, "14:30"), why: "Afternoon" },
    ] });
    expect(reply.rejected).toEqual([]);
    await settle();
    expect(spawnMock.mock.calls.length).toBe(before);
    expect(statuses("calendar_hook_runs").at(-1)).toBe("suppressed");
    expect(statuses("board_hook_runs").at(-1)).toBe("suppressed");
  });

  it("what a run it started by hand does", async () => {
    const id = await guessed();
    const [block] = await blocksOf(id);
    hookConfig = [hook("calendar.block_changed")];
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: true }), 200);
    await settle();
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: false }), 200);
    await settle();
    const before = spawnMock.mock.calls.length;
    const { runId } = await expectStatus(call("POST", "/api/calendar/runs", { owner: "@operator" }, { ...await asHookSession(), "content-length": "1" }), 202);
    const sessionId = h.spawned.at(-1)!.session.id;
    expect(runId).toBeTruthy();
    await contextOf(sessionId);
    await submitAs(sessionId, { summary: "Planned.", changes: [{ op: "move", todoId: id, blockId: block!.id, start: at(MONDAY, "14:00"), end: at(MONDAY, "14:30"), why: "Afternoon" }] });
    await settle();
    expect(spawnMock.mock.calls.length).toBe(before);
    expect(statuses("calendar_hook_runs").at(-1)).toBe("suppressed");
  });

  it("but a run nobody's hook is behind fires them", async () => {
    const id = await guessed();
    const [block] = await blocksOf(id);
    hookConfig = [hook("calendar.block_changed")];
    const run = await fireRun(h);
    await contextOf(run.sessionId);
    await submitAs(run.sessionId, { summary: "Planned.", changes: [{ op: "move", todoId: id, blockId: block!.id, start: at(MONDAY, "14:00"), end: at(MONDAY, "14:30"), why: "Afternoon" }] });
    await settle();
    expect(statuses("calendar_hook_runs")).toEqual(["ok"]);
  });
});

describe("what follows from a board member's change fires no hook", () => {
  const changes = () => import("../changes.js");

  it("when the placer settles it, and does once somebody else changes the same calendar", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const user = createUser(h.db, { email: "m@example.test", displayName: "M", passwordHash: "x", instanceRole: null as never, createdBy: "operator", now: Date.now() });
    const owner = `user:${user.id}`;
    (await import("../store.js")).updateOwnerSettings(h.db, owner, { enabled: true, timeZone: "Europe/London" }, { calendar: { enabled: true } });
    const id = await planned("too much", { estimateMin: 600, owner });
    await settle();
    hookConfig = [hook(["calendar.at_risk_changed", "calendar.busy_changed"])];
    const due = async (value: string, actor: string) => {
      const { getWorkItem, updateWorkItemConditional } = await import("../../work-items/store.js");
      updateWorkItemConditional(id, { dueAt: value }, { expectedVersion: getWorkItem(id)!.version, actor });
      await settle();
    };
    const heard: string[] = [];
    const stop = (await changes()).onDeadlineChanges((whose) => void heard.push(whose));
    await due(at(MONDAY, "18:00"), owner);
    expect(heard).toEqual([owner]);
    expect(statuses("calendar_hook_runs")).toEqual([]);
    await due(at("2027-01-08", "18:00"), "operator");
    stop();
    expect(heard).toEqual([owner, owner]);
    expect(statuses("calendar_hook_runs")).toEqual(["ok"]);
  });
});
