import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, contextOf, emptyRuns, fireRun, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, blocksOf, call, emptyCalendar, expectStatus, MONDAY, planned, schedule, settle } from "./placement-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";

/**
 * Hooks and loops, through the routes an employee's tools call. A session's writes are recorded under its employee's
 * name, the placer's and a run's under their own: none of that may hide the hook that is behind them.
 */

const spawnMock = vi.fn();
vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: (...args: unknown[]) => spawnMock(...args) }));
vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
// A run on a member's calendar waits for the check of its engine's version (sessions/held); these tests are about what makes one.
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({ ...await original<object>(), heldEngineMayRun: () => true, heldRunVerdict: () => ({ ok: true }) }));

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
  const { calendarServices } = await import("../../gateway/api.js");
  stopHooks = (await import("../hooks/dispatcher.js")).installCalendarHooks(h.context, calendarServices(h.context).googleSync());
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
    h.db.exec("DELETE FROM calendar_causes");
    await scheduleAs(id, { estimateMin: 50 }, await asHookSession());
    // What the placer then does for it is that session's too.
    expect(h.db.prepare("SELECT json_extract(cause, '$.sessionId') FROM calendar_causes WHERE scope = 'repair'").pluck().all()).toEqual([expect.any(String), expect.any(String)]);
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

  it("when it ignores a Google event, makes a Todo of it or unlinks that", async () => {
    grantEmployee(h.db, "me", "route-worker");
    makePrivate(h.db, "me", { personalOwner: "@operator" });
    (await import("../../work-items/store.js")).ensureDepartmentRegistered("ops");
    h.db.prepare(`INSERT INTO calendar_external_events (owner, calendar_id, event_id, title, "start", "end", all_day, busy, organizer_self, attendee_count, editable, etag, updated)
      VALUES ('@operator', 'work', 'e1', 'Standup', ?, ?, 0, 1, 1, 0, 1, 'x', ?)`).run(at(MONDAY, "10:00"), at(MONDAY, "10:30"), at(MONDAY, "07:00"));
    const { calendarServices } = await import("../../gateway/api.js");
    const { google, googleSync } = calendarServices(h.context);
    const client = { eventDetail: async () => ({ description: "", attendees: [] }) };
    vi.spyOn(google(), "calendar").mockReturnValue(client as never);
    vi.spyOn(googleSync(), "contextFor").mockReturnValue({ db: h.db, owner: "@operator", config: h.context.getConfig(), now: Date.now(), client, personalBoard: () => "ops", tell: () => undefined } as never);
    const event = "/api/calendar/events/work/e1";
    const behind = () => h.db.prepare("SELECT json_extract(cause, '$.sessionId') FROM calendar_causes WHERE scope = 'repair'").pluck().all();

    hookConfig = [hook(["calendar.synced", "todo.created", "todo.scheduling_changed"])];
    await expectStatus(call("PATCH", event, { owner: "@operator", ignored: true }), 200);
    await settle();
    // A body that may be left out is read only when its length says there is one.
    const headers = { ...await asHookSession(), "content-length": "1" };
    const { id: sessionId } = ((await spawnMock.mock.results.at(-1)!.value) as { session: { id: string } }).session;
    await expectStatus(call("PATCH", event, { owner: "@operator", ignored: false }, headers), 200);
    await settle();
    expect(statuses("calendar_hook_runs")).toEqual(["ok", "suppressed"]);
    const { todoId } = await expectStatus(call("POST", `${event}/todo`, { owner: "@operator", board: "ops" }, headers), 201);
    await settle();
    expect(todoId).toBeTruthy();
    // It being made, and given the event's time.
    expect(statuses("board_hook_runs")).toEqual(["suppressed", "suppressed"]);
    h.db.exec("DELETE FROM calendar_causes");
    await expectStatus(call("DELETE", `${event}/todo`, { owner: "@operator" }, headers), 200);
    expect(behind()).toEqual([sessionId]);

    // Taking one back is its own doer's, and is neither a sync nor a change to the Todo: no hook hears of it.
    const firings = [statuses("calendar_hook_runs"), statuses("board_hook_runs")];
    const undoLast = async (who: Record<string, string>) => {
      const change = h.db.prepare("SELECT id FROM calendar_changes WHERE entity = 'event' AND reason IS NULL ORDER BY rowid DESC LIMIT 1").pluck().get();
      h.db.exec("DELETE FROM calendar_causes");
      await expectStatus(call("POST", `/api/calendar/changes/${change}/undo`, {}, who), 200);
    };
    hookConfig = [hook(["calendar.synced", "calendar.block_changed", "calendar.busy_changed", "todo.created", "todo.scheduling_changed"])];
    await undoLast(headers);
    expect(behind()).toEqual([sessionId]);
    await settle();
    await expectStatus(call("PATCH", event, { owner: "@operator", ignored: true }, headers), 200);
    await settle();
    expect(statuses("calendar_hook_runs")).toEqual([...firings[0]!, "suppressed"]);
    await undoLast({});
    expect(h.db.prepare("SELECT json_extract(cause, '$.kind') FROM calendar_causes WHERE scope = 'repair'").pluck().all()).toEqual(["operator"]);
    await settle();
    expect([statuses("calendar_hook_runs"), statuses("board_hook_runs")]).toEqual([[...firings[0]!, "suppressed"], firings[1]]);
    vi.restoreAllMocks();
  });

  it("and the cost of a stopped run, which arrives after it closed, fires none and is nobody's doing", async () => {
    await guessed();
    hookConfig = [hook(["calendar.synced", "calendar.at_risk_changed", "calendar.block_changed", "calendar.busy_changed", "calendar.time_off_changed", "todo.scheduling_changed"])];
    const run = await fireRun(h);
    const { notifyLateTurnCost } = await import("../../sessions/settled-listeners.js");
    (h.runs as unknown as { expire(id: string): void }).expire(run.runId);
    await settle();
    const causes = () => h.db.prepare("SELECT scope, cause FROM calendar_causes ORDER BY scope, cause").all();
    const before = causes();
    const told: string[] = [];
    const stop = h.runs.onRuns((owner) => void told.push(owner));
    notifyLateTurnCost(run.sessionId);
    await settle();
    stop();
    expect(told).toEqual(["@operator"]);
    expect(causes()).toEqual(before);
    expect([statuses("calendar_hook_runs"), statuses("board_hook_runs")]).toEqual([[], []]);
  });

  it("and a cost Claude reports between turns reaches the runs page, once it is recorded", async () => {
    await guessed();
    const run = await fireRun(h);
    const { claudeSpendLedger } = await import("../../gateway/claude-spend-ledger.js");
    (h.runs as unknown as { expire(id: string): void }).expire(run.runId);
    await settle();
    const told: string[] = [];
    const stop = h.runs.onRuns((owner) => void told.push(owner));
    const ledger = claudeSpendLedger(() => {});
    const spent = { cost: 0.02, numTurns: 0, costMark: { conversation: "c1", mark: { from: 0, counted: { r1: 10 } }, after: 0 } };
    expect(ledger.record(run.sessionId, spent)).toBe(true);
    expect(told).toEqual(["@operator"]);
    // Counted already, so nothing is recorded and nobody is told.
    expect(ledger.record(run.sessionId, spent)).toBe(false);
    expect(told).toEqual(["@operator"]);
    stop();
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

/** A member with a calendar and one placed Todo on an open board, which a run has already looked at. */
async function memberWithWork(email: string) {
  const { createUser } = await import("../../accounts/users.js");
  const user = createUser(h.db, { email, displayName: "M", passwordHash: "x", createdBy: "operator", now: Date.now() });
  const owner = `user:${user.id}`;
  (await import("../store.js")).updateOwnerSettings(h.db, owner, { enabled: true, timeZone: "Europe/London" }, { calendar: { enabled: true } });
  (await import("../../work-items/store.js")).ensureDepartmentRegistered("ops");
  (await import("../../accounts/board-members.js")).upsertGrant(h.db, { userId: user.id, department: "ops", role: "collaborator", grantedBy: "test" });
  const id = await planned("mine", { estimateMin: 30, owner }, { department: "ops" });
  await settle();
  const run = await fireRun(h, owner);
  await contextOf(run.sessionId);
  await submitAs(run.sessionId, { summary: "As it is.", changes: [] });
  await settle();
  h.db.exec("DELETE FROM calendar_hook_runs");
  return { owner, id };
}

async function busyBy(actor: string, owner: string, hour = "15") {
  const { commitChangeSet } = await import("../changes.js");
  const { writeBusy } = await import("../placement-store.js");
  commitChangeSet(h.db, owner, { actor, source: "web" }, (set) => void writeBusy(h.db, set, {
    id: `bz_${owner}`, owner, title: "Doctor", start: at(MONDAY, `${hour}:00`), end: at(MONDAY, `${hour}:30`), allDay: false, createdBy: actor, reason: null,
  } as never));
  await settle();
}

/** Repeating Todos are made and skipped by the calendar as time passes, for whoever set them to repeat. */
describe("what a repeating Todo makes and closes by itself is the doing of whoever set it", () => {
  const day = (date: number) => at(`2027-01-0${date}`, "08:00");
  const REPEATS = { board: "ops", template: { title: "Tidy", estimateMin: 30 }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0 };
  /** What the Todo hooks did since this was last asked: a hook's own runs stay, as the loop guard reads them. */
  let seen = 0;
  function events(): string[] {
    const rows = h.db.prepare("SELECT rowid AS at, event || ' ' || status AS what FROM board_hook_runs WHERE rowid > ? ORDER BY rowid").all(seen) as Array<{ at: number; what: string }>;
    seen = rows.at(-1)?.at ?? seen;
    return rows.map(({ what }) => what);
  }
  const lastActor = (event: string) => JSON.parse(h.db.prepare("SELECT payload FROM board_hook_runs WHERE event = ? ORDER BY rowid DESC LIMIT 1").pluck().get(event) as string).actor;
  async function sweepOn(date: number) {
    events();
    vi.setSystemTime(new Date(day(date)));
    h.repair.sweep();
    await settle();
    return events();
  }
  beforeEach(async () => {
    h.db.exec("DELETE FROM calendar_series; DELETE FROM calendar_occurrences");
    seen = 0;
    (await import("../../work-items/store.js")).ensureDepartmentRegistered("ops");
  });

  it("a hook's session: none of its Todos fire that hook, on any day, until a person takes the series over", async () => {
    hookConfig = [hook(["todo.created", "todo.status_changed"])];
    await planned("anything", {}, { department: "ops" });
    await settle();
    const headers = await asHookSession();
    events();
    const { series } = await expectStatus(call("POST", "/api/calendar/series", { owner: "@operator", ...REPEATS }, headers), 201);
    await settle();
    expect(events()).toEqual(["todo.created suppressed"]);
    // Yesterday's is skipped and today's made, with nobody there; and so after the hook's own runs are pruned.
    expect(await sweepOn(5)).toEqual(["todo.status_changed suppressed", "todo.created suppressed"]);
    h.db.exec("DELETE FROM board_hook_runs");
    seen = 0;
    expect(await sweepOn(6)).toEqual(["todo.status_changed suppressed", "todo.created suppressed"]);
    await expectStatus(call("PATCH", `/api/calendar/series/${series.id}`, { template: { title: "Tidy up", estimateMin: 30 } }), 200);
    expect(await sweepOn(7)).toEqual(["todo.status_changed ok", "todo.created ok"]);
  });

  it("a hook's session that skips one or deletes the series, and the operator who does", async () => {
    const { series } = await expectStatus(call("POST", "/api/calendar/series", { owner: "@operator", ...REPEATS }), 201);
    await settle();
    const open = () => h.db.prepare("SELECT todo_id FROM calendar_occurrences WHERE closed_at IS NULL").pluck().get() as string;
    hookConfig = [hook("todo.status_changed")];
    await expectStatus(call("POST", `/api/calendar/occurrences/${open()}/skip`, {}), 200);
    await settle();
    expect(events()).toEqual(["todo.status_changed ok"]);
    expect(lastActor("todo.status_changed")).toMatchObject({ kind: "operator" });
    const headers = { ...await asHookSession(), "content-length": "1" };
    await sweepOn(5);
    await expectStatus(call("POST", `/api/calendar/occurrences/${open()}/skip`, { owner: "@operator" }, headers), 200);
    await settle();
    expect(events()).toEqual(["todo.status_changed suppressed"]);
    expect(lastActor("todo.status_changed")).toMatchObject({ kind: "employee", employee: "route-worker", sessionId: expect.any(String) });
    await sweepOn(6);
    await expectStatus(call("DELETE", `/api/calendar/series/${series.id}`, { owner: "@operator", closeOpen: true }, headers), 200);
    await settle();
    expect(events()).toEqual(["todo.status_changed suppressed"]);
  });

  it.each([
    ["by themselves", (owner: string) => ({ actor: owner, source: "web" as const })],
    ["for them by an employee", () => ({ actor: "employee:route-worker", source: "tool" as const, sessionId: "someone" })],
  ])("a member: nothing their calendar then makes or skips fires one, set up %s", async (how, by) => {
    const { owner } = await memberWithWork(`repeats-${how.replaceAll(" ", "-")}@example.test`);
    const series = await import("../series.js");
    const { commitChangeSet } = await import("../changes.js");
    const author = by(owner);
    const now = new Date().toISOString();
    commitChangeSet(h.db, owner, author, (set) => series.writeSeries(h.db, set, {
      ...REPEATS, parentId: null, kind: "skippable", id: series.newSeriesId(), owner, rule: { freq: "daily", interval: 1 }, fixedTime: null, stackLimit: 5, endsOn: null,
      owedFrom: MONDAY, paused: false, endedAt: null, createdBy: author.actor, createdAt: now, updatedAt: now,
    }));
    await settle();
    hookConfig = [hook(["todo.created", "todo.status_changed", "calendar.at_risk_changed", "calendar.block_changed"])];
    expect(await sweepOn(4)).toEqual([]);
    // What is now waiting for a repair, or a run, waits for the member alone.
    h.db.exec("DELETE FROM calendar_causes WHERE scope IN ('repair', 'owed')");
    series.sweepSeries(h.db, h.context.getConfig(), Date.parse(day(5)));
    await new Promise((resolve) => setImmediate(resolve));
    const waiting = h.db.prepare("SELECT DISTINCT scope || ' ' || json_extract(cause, '$.kind') FROM calendar_causes WHERE owner = ? AND scope IN ('repair', 'owed') ORDER BY scope").pluck().all(owner);
    expect(waiting).toEqual(["owed member", "repair member"]);
    vi.setSystemTime(new Date(day(5)));
    await settle();
    expect(events()).toEqual([]);
    expect(h.db.prepare("SELECT outcome FROM calendar_occurrences ORDER BY period_start").pluck().all()).toEqual(["skipped", null]);
    expect(statuses("calendar_hook_runs")).toEqual([]);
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

  it.each([
    ["is started", async () => undefined],
    ["is started after a restart", async () => { h.runs.stop(); h.runs.start(); }],
    ["follows one that passed its deadline", async (owner: string) => { const { runId } = await fireRun(h, owner); (h.runs as unknown as { expire(id: string): void }).expire(runId); }],
    ["follows one a restart cut off", async (owner: string) => { await fireRun(h, owner); h.runs.stop(); h.runs.start(); }],
  ])("when the run it asked for %s", async (how, first) => {
    const { owner, id } = await memberWithWork(`${how.replaceAll(" ", "-")}@example.test`);
    hookConfig = [hook("calendar.block_changed")];
    await busyBy(owner, owner);
    await first(owner);
    const move = async (hour: string) => {
      const run = await fireRun(h, owner);
      await contextOf(run.sessionId);
      const blockId = h.db.prepare("SELECT id FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(id);
      const reply = await submitAs(run.sessionId, { summary: "Moved.", changes: [{ op: "move", todoId: id, blockId, start: at(MONDAY, `${hour}:00`), end: at(MONDAY, `${hour}:30`), why: "Afternoon" }] });
      expect(reply.rejected).toEqual([]);
      await settle();
    };
    await move("14");
    expect(statuses("calendar_hook_runs")).toEqual([]);
    // Done for them: the next run is for whoever changes it next.
    await busyBy("@operator", owner, "16");
    await move("13");
    expect(statuses("calendar_hook_runs")).toEqual(["ok"]);
  });

  it("when the repair it asked for fails at first", async () => {
    const { owner, id } = await memberWithWork("repair@example.test");
    hookConfig = [hook("calendar.at_risk_changed")];
    const { getWorkItem, updateWorkItemConditional } = await import("../../work-items/store.js");
    h.db.exec("CREATE TEMP TRIGGER no_states BEFORE INSERT ON calendar_deadline_states BEGIN SELECT RAISE(ABORT, 'no'); END");
    updateWorkItemConditional(id, { dueAt: at(MONDAY, "08:10") }, { expectedVersion: getWorkItem(id)!.version, actor: owner });
    await settle();
    h.db.exec("DROP TRIGGER no_states");
    h.repair.sweep();
    await settle();
    expect(h.db.prepare("SELECT state FROM calendar_deadline_states WHERE todo_id = ?").pluck().get(id)).toBe("will_miss");
    expect(statuses("calendar_hook_runs")).toEqual([]);
  });
});

it("an instance owner is the operator, so what they do to a calendar of their own fires hooks", async () => {
  const { createUser } = await import("../../accounts/users.js");
  const boss = createUser(h.db, { email: "boss@example.test", displayName: "B", passwordHash: "x", instanceRole: "owner", createdBy: "operator", now: Date.now() });
  hookConfig = [hook("calendar.busy_changed")];
  await busyBy(`user:${boss.id}`, `user:${boss.id}`);
  expect(statuses("calendar_hook_runs")).toEqual(["ok"]);
});

it("an all-day block turned into a timed one is time off taken back, and busy time", async () => {
  const made = await expectStatus(call("POST", "/api/calendar/busy", { owner: "@operator", title: "Away", allDay: true, start: "2027-01-06", end: "2027-01-07" }), 201);
  await settle();
  hookConfig = [hook(["calendar.time_off_changed", "calendar.busy_changed"])];
  await expectStatus(call("PATCH", `/api/calendar/busy/${made.busy?.id ?? made.block?.id ?? made.id}`, { allDay: false, start: at("2027-01-06", "10:00"), end: at("2027-01-06", "11:00") }), 200);
  await settle();
  expect(h.db.prepare("SELECT event FROM calendar_hook_runs ORDER BY event").pluck().all()).toEqual(["calendar.busy_changed", "calendar.time_off_changed"]);
});
