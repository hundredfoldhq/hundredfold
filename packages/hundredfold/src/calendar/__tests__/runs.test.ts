import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asSession, contextOf, emptyRuns, fireRun, home, proposedChanges, readRuns, runConfig, settings, sized, startRuns, stopRuns, submitAs, type RunsHarness,
} from "./runs-harness.js";
import {
  at, blocksOf, call, dropPlanner, readCalendar, createTodo, emptyCalendar, expectStatus, MONDAY, planned, schedule, settle, spans,
} from "./placement-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
// A run on a member's calendar waits for the check of its engine's version (sessions/held); these runs are about everything else.
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({ ...await original<object>(), heldEngineMayRun: () => true, heldRunVerdict: () => ({ ok: true }) }));

/** A run from its trigger to its record: what starts one, what holds it, what its session may do, and undoing it. */

let h: RunsHarness;

beforeAll(async () => {
  h = await startRuns();
});
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  fs.rmSync(path.join(home, "calendar"), { recursive: true, force: true });
});

/** An auto-scheduled Todo with its block placed, and nothing owed for having made it. */
async function placedTodo(title: string, fields: Record<string, unknown> = { estimateMin: 60 }, todo: Record<string, unknown> = {}) {
  const id = await planned(title, fields, todo);
  await settle();
  h.db.prepare("UPDATE calendar_owners SET run_requested_at = NULL").run();
  return id;
}

const writeConfigFile = (text: string, name = "operator") => {
  fs.mkdirSync(path.join(home, "calendar"), { recursive: true });
  fs.writeFileSync(path.join(home, "calendar", `${name}.md`), text);
};

const rows = () => h.db.prepare('SELECT status, "trigger" AS "trigger", skip_reason AS skip, fail_reason AS fail FROM calendar_runs ORDER BY rowid')
  .all() as Array<{ status: string; trigger: string; skip: string | null; fail: string | null }>;

const requested = () => h.db.prepare("SELECT run_requested_at FROM calendar_owners WHERE owner = '@operator'").pluck().get() as string | null;

const move = (todoId: string, blockId: string, from: string, to: string) =>
  ({ op: "move", todoId, blockId, start: at(MONDAY, from), end: at(MONDAY, to), why: "Better in the afternoon" });

const report = (changes: unknown[] = []) => ({ changes, summary: "Planned the day." });

/** Apply one move of the only block of `todoId`. */
async function appliedMove(todoId: string, from = "14:00", to = "15:00") {
  const [block] = await blocksOf(todoId);
  const run = await fireRun(h);
  await submitAs(run.sessionId, report([move(todoId, block!.id, from, to)]));
  return { ...run, block: block! };
}

/** Something a run would see differently, so the next one is not skipped as unchanged. */
async function change() {
  await placedTodo(`more ${Math.random()}`);
}

describe("a run", () => {
  it("is a session acting for the owner, told the calendar, and closed by its one submit", async () => {
    const todo = await placedTodo("write the report");
    const run = await fireRun(h);
    const { input } = h.spawned[0]!;
    expect(input.requester).toEqual({ person: "@operator", source: "calendar_run", scopeBoard: null });
    expect(input.provenance).toEqual({ source: "calendar", sourceRef: `calendar-run:${run.runId}` });
    expect(input).toMatchObject({ employee: null, engine: "claude", fallbackMode: "auto-resume" });
    expect(input.prompt).toContain(run.runId);

    const told = await contextOf(run.sessionId);
    expect(told).toMatchObject({ runId: run.runId, owner: "@operator", timeZone: "Europe/London" });
    expect(told.todos.map((entry: { todoId: string }) => entry.todoId)).toEqual([todo]);
    const [block] = await blocksOf(todo);
    expect(told.blocks.map((entry: { id: string }) => entry.id)).toEqual([block!.id]);

    const reply = await submitAs(run.sessionId, { ...report([move(todo, block!.id, "14:00", "15:00")]), decidedAgainst: ["Tuesday"] });
    expect(reply.rejected).toEqual([]);
    expect(reply.applied).toEqual([expect.objectContaining({ op: "move", todoId: todo, blockId: block!.id })]);
    expect(spans(await blocksOf(todo))).toEqual(["04 14:00-15:00"]);

    const [record] = await readRuns();
    expect(record).toMatchObject({ id: run.runId, status: "applied", trigger: "manual", sessionId: run.sessionId, engine: "claude" });
    expect(record!.summary).toBe("Planned the day.\n\nDecided against:\n- Tuesday");
    await submitAs(run.sessionId, report(), 409);
  });

  it("is the planner's when the calendar names one, from its trigger to its submitted changes: the same run, as the person's own agent", async () => {
    const todo = await placedTodo("write the report");
    // The calendar file the instance seeds, which names no employee, and the offer the person accepts.
    fs.mkdirSync(path.join(home, "calendar"), { recursive: true });
    fs.copyFileSync(new URL("../../../template/calendar.md", import.meta.url), path.join(home, "calendar", "operator.md"));
    try {
      const made = await expectStatus(call("POST", "/api/calendar/planner", {}), 201);
      expect(made.employee).toBe("planner");
      expect(fs.readFileSync(path.join(home, "calendar", "operator.md"), "utf-8")).toContain("employee: planner\n");
      // The instance's default model is opus: the planner's file names none, and its run passes the session that model in so many words.
      const handOut = h.context.getConfig;
      h.context.getConfig = () => { const given = handOut(); return { ...given, engines: { ...given.engines, [given.engines.default]: { model: "opus" } } } as typeof given; };
      let run: Awaited<ReturnType<typeof fireRun>>;
      try {
        expect(fs.readFileSync(path.join(home, "calendar", "operator.md"), "utf-8")).not.toMatch(/^model: (?!null)\S/m);
        run = await fireRun(h);
      } finally {
        h.context.getConfig = handOut;
      }
      const { input, session } = h.spawned[0]!;
      expect(input).toMatchObject({ employee: "planner", engine: "claude", model: "opus", starter: { kind: "run" } });
      expect(input.requester).toEqual({ person: "@operator", source: "calendar_run", scopeBoard: null });
      expect(session.employee).toBe("planner");
      // Its session is told the same calendar and applies its changes by the same one submit.
      expect((await contextOf(run.sessionId)).todos.map((entry: { todoId: string }) => entry.todoId)).toEqual([todo]);
      const [block] = await blocksOf(todo);
      const reply = await submitAs(run.sessionId, { ...report([move(todo, block!.id, "14:00", "15:00")]), decidedAgainst: ["Tuesday"] });
      expect([reply.rejected, reply.applied.length]).toEqual([[], 1]);
      expect(spans(await blocksOf(todo))).toEqual(["04 14:00-15:00"]);
      const [record] = await readRuns();
      expect(record).toMatchObject({ id: run.runId, status: "applied", employee: "planner", sessionId: run.sessionId });
      expect(record!.changes).toEqual([expect.objectContaining({ op: "move", todoId: todo, blockId: block!.id })]);
      await submitAs(run.sessionId, report(), 409);
    } finally {
      dropPlanner(h.db);
    }
  });

  it("applies what passes as one change set and says why the rest did not", async () => {
    const first = await placedTodo("first");
    const second = await placedTodo("second");
    const [a] = await blocksOf(first);
    const [b] = await blocksOf(second);
    const run = await fireRun(h);
    const { onCalendarChanges } = await import("../changes.js");
    const sets: string[] = [];
    const stop = onCalendarChanges((set) => sets.push(set.source));
    const reply = await submitAs(run.sessionId, report([
      move(first, a!.id, "14:00", "15:00"),
      move(second, b!.id, "14:30", "15:30"),
      { op: "place", todoId: first, start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00"), why: "More" },
    ]));
    stop();
    expect(reply.applied.map((item: { todoId: string }) => item.todoId)).toEqual([first]);
    expect(reply.rejected.map((item: { change: { op: string }; rule: string }) => [item.change.op, item.rule]))
      .toEqual([["move", "FR-021"], ["place", "FR-056"]]);
    // The run's one set; what repair then does for the rest is its own.
    expect(sets.filter((source) => source === "run")).toHaveLength(1);
  });

  it("leaves a block alone that somebody changed after the run started", async () => {
    const todo = await placedTodo("mine");
    const [block] = await blocksOf(todo);
    const run = await fireRun(h);
    await contextOf(run.sessionId);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`,
      { start: at(MONDAY, "11:00"), end: at(MONDAY, "12:00"), pinned: false }), 200);
    const reply = await submitAs(run.sessionId, report([move(todo, block!.id, "14:00", "15:00")]));
    expect(reply.applied).toEqual([]);
    expect(reply.rejected).toEqual([expect.objectContaining({ rule: "FR-056" })]);
    expect(spans(await blocksOf(todo))).toEqual(["04 11:00-12:00"]);
  });

  it("stores an estimate as suggested, and never over a person's", async () => {
    const guessed = await placedTodo("guessed", {});
    const confirmed = await placedTodo("confirmed", { estimateMin: 60 });
    const run = await fireRun(h);
    const reply = await submitAs(run.sessionId, report([
      { op: "estimate", todoId: guessed, estimateMin: 90, why: "Looks bigger" },
      { op: "estimate", todoId: confirmed, estimateMin: 90, why: "Looks bigger" },
    ]));
    expect(reply.applied.map((item: { todoId: string }) => item.todoId)).toEqual([guessed]);
    expect(reply.rejected).toEqual([expect.objectContaining({ rule: "FR-013" })]);
    expect(await expectStatus(call("GET", `/api/work-items/${guessed}/schedule`), 200))
      .toMatchObject({ estimateMin: 90, estimateKind: "suggested" });
    expect(h.announced).toEqual([guessed]);
  });

  it("answers its tools only to the run's own session, which must prove who it is", async () => {
    await placedTodo("x");
    const run = await fireRun(h);
    await expectStatus(call("POST", "/api/calendar/run-turn/context", {}), 403);
    const other = h.registry.createSession({ engine: "claude", source: "web", sourceRef: "web:other" } as never);
    const refused = await expectStatus(call("POST", "/api/calendar/run-turn/context", {}, await asSession(other.id)), 409);
    expect(refused.code).toBe("run_closed");
    // A second session made to look like the run's is not the one it was started on.
    const twin = h.registry.createSession({
      engine: "claude", source: "calendar", sourceRef: `calendar-run:${run.runId}`, sessionKey: `calendar-run:${run.runId}`,
    } as never);
    await expectStatus(call("POST", "/api/calendar/run-turn/context", {}, await asSession(twin.id)), 409);
  });

  it("finds room for a new urgent Todo in a full week, or flags it at risk with a reason", async () => {
    // Five working days of 8 hours, all taken by auto-scheduled work.
    for (let i = 0; i < 10; i += 1) await placedTodo(`week ${i}`, { estimateMin: 240 });
    const dueAt = at("2027-01-06", "17:00");
    const urgent = await placedTodo("urgent", { estimateMin: 120 }, { dueAt, priority: 3 });
    // Repair only adds: the new work lands after the week that was already planned, past its deadline.
    expect((await blocksOf(urgent)).every((block) => block.start > dueAt)).toBe(true);

    const run = await fireRun(h);
    const reply = await submitAs(run.sessionId, report(proposedChanges(await contextOf(run.sessionId))));
    expect(reply.rejected).toEqual([]);
    const blocks = await blocksOf(urgent);
    const minutes = blocks.reduce((sum, block) => sum + (Date.parse(block.end) - Date.parse(block.start)) / 60_000, 0);
    const flagged = (await readRuns())[0]!.atRisk.find((item: { todoId: string }) => item.todoId === urgent);
    expect(blocks.every((block) => block.end <= dueAt) && minutes >= 120 || !!flagged).toBe(true);
    expect(blocks.map((block) => block.end <= dueAt)).not.toContain(false);
  });
});

describe("a scripted run over a full week (SC-001)", () => {
  it("leaves no block that breaks a rule: 20 auto-scheduled Todos among a week of meetings", async () => {
    const days = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"];
    for (const day of days) {
      for (const [from, to] of [["10:00", "11:00"], ["13:00", "14:00"], ["15:30", "16:00"]]) {
        await expectStatus(call("POST", "/api/calendar/busy", { title: "Meeting", start: at(day, from!), end: at(day, to!) }), 201);
      }
    }
    for (let i = 0; i < 20; i += 1) {
      await placedTodo(`task ${i}`, { estimateMin: 30 + (i % 4) * 30 }, {
        priority: i % 4,
        ...(i % 3 === 0 ? { dueAt: at(days[i % 5]!, "17:00") } : {}),
      });
    }
    const run = await fireRun(h);
    const reply = await submitAs(run.sessionId, report(proposedChanges(await contextOf(run.sessionId))));
    expect(reply.rejected).toEqual([]);

    const { buildSnapshot } = await import("../snapshot.js");
    const { checkChanges } = await import("../runs/validate.js");
    const { snapshot } = buildSnapshot(h.db, "@operator", h.context.getConfig());
    expect(snapshot.blocks.length).toBeGreaterThanOrEqual(20);
    const broken = snapshot.blocks.flatMap((block) => checkChanges({
      snapshot: { ...snapshot, blocks: snapshot.blocks.filter((other) => other.id !== block.id) },
      now: Date.now(),
      changes: [{ op: "place", todoId: block.todoId, start: block.start, end: block.end, why: "score" }],
      unchanged: new Set(snapshot.blocks.map((other) => other.id)),
      readable: () => true,
    }).rejected.map((item) => `${block.todoId} ${block.start} ${item.rule} ${item.reason}`));
    expect(broken).toEqual([]);
  });
});

describe("what starts one", () => {
  it("starts none while nothing a run reads has changed (SC-004)", async () => {
    const todo = await placedTodo("steady");
    await appliedMove(todo);
    for (const minute of ["09:00", "10:00", "11:00"]) {
      vi.setSystemTime(new Date(at(MONDAY, minute)));
      expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "unchanged" });
    }
    expect(h.spawned).toHaveLength(1);
    await change();
    await fireRun(h);
    expect(h.spawned).toHaveLength(2);
  });

  it("starts none with nothing to plan, and none for a calendar that is off", async () => {
    expect(await h.runs.fire("@operator", "manual")).toEqual({ skipped: "unchanged" });
    h.db.prepare("UPDATE calendar_owners SET enabled = 0 WHERE owner = '@operator'").run();
    try {
      expect(await h.runs.fire("@operator", "manual")).toEqual({ skipped: "disabled" });
    } finally {
      h.db.prepare("UPDATE calendar_owners SET enabled = 1 WHERE owner = '@operator'").run();
    }
    // Nobody has that account, so nothing is recorded for it either.
    expect(await h.runs.fire("user:nobody", "manual")).toBeUndefined();
    expect(h.spawned).toEqual([]);
  });

  it("does nothing at all with the instance switch off", async () => {
    await placedTodo("x");
    settings.calendar = { enabled: false };
    expect(await h.runs.fire("@operator", "manual")).toBeUndefined();
    expect(await h.runs.tick("hourly")).toBe("the calendar is off");
    h.runs.request("@operator", "edit");
    expect(rows()).toEqual([]);
  });

  it("keeps one run open per calendar, and takes up what arrives during it", async () => {
    await placedTodo("x");
    const run = await fireRun(h);
    expect(await h.runs.fire("@operator", "manual")).toEqual({ followUp: true });
    expect(requested()).not.toBeNull();
    await submitAs(run.sessionId, report());
    // Owed and no longer blocked: it waits out its quiet period.
    expect(rows().map((row) => row.status)).toEqual(["applied"]);
    expect(requested()).not.toBeNull();
    expect((h.runs as any).timers.has("@operator")).toBe(true);
  });

  it("makes one run of several changes, after a quiet moment, named for the trigger", async () => {
    await placedTodo("x");
    const options = (h.runs as any).options;
    const quiet = options.quietMs;
    options.quietMs = 40;
    try {
      await expectStatus(call("POST", "/api/calendar/time-off", { from: "2027-01-05", to: "2027-01-05" }), 201);
      await expectStatus(call("POST", "/api/calendar/time-off", { from: "2027-01-07", to: "2027-01-07" }), 201);
      expect(rows()).toEqual([]);
      await vi.waitFor(() => expect(rows()).toHaveLength(1));
    } finally {
      options.quietMs = quiet;
    }
    expect(rows()[0]).toMatchObject({ status: "running", trigger: "time_off" });
  });

  it("is asked for by busy time, a day's override, a scheduling edit and a new auto-scheduled Todo", async () => {
    const todo = await placedTodo("x");
    const asked = async (act: () => Promise<unknown>) => {
      h.db.prepare("UPDATE calendar_owners SET run_requested_at = NULL").run();
      await act();
      await settle();
      return requested() !== null;
    };
    expect(await asked(() => expectStatus(call("POST", "/api/calendar/busy",
      { title: "Dentist", start: at(MONDAY, "15:00"), end: at(MONDAY, "16:00") }), 201))).toBe(true);
    expect(await asked(() => expectStatus(call("PUT", "/api/calendar/overrides/2027-01-05", { kind: "off" }), 200))).toBe(true);
    expect(await asked(() => schedule(todo, { estimateMin: 120 }))).toBe(true);
    expect(await asked(() => planned("new", { estimateMin: 30 }))).toBe(true);
    // Not what the placer or a plain Todo does.
    expect(await asked(async () => h.repair.run("@operator"))).toBe(false);
    expect(await asked(() => createTodo({ title: "not scheduled" }))).toBe(false);
  });

  it("is asked for by replanning from now", async () => {
    await placedTodo("x");
    await expectStatus(call("POST", "/api/calendar/replan-from-now", {}, sized), 200);
    expect(requested()).not.toBeNull();
  });

  it("runs every calendar that wants the hourly tick", async () => {
    await placedTodo("x");
    writeConfigFile("---\nruns:\n  hourly: false\n---\n");
    expect(await h.runs.tick("hourly")).toBe("the hourly check is off for every calendar that is turned on");
    expect(await h.runs.tick("manual")).toBe("a run started");
    expect(rows()[0]).toMatchObject({ trigger: "manual" });
  });

  it("starts one by hand over the API", async () => {
    await placedTodo("x");
    const started = await expectStatus(call("POST", "/api/calendar/runs", {}, sized), 202);
    expect(started.runId).toBe(h.db.prepare("SELECT id FROM calendar_runs").pluck().get());
    await submitAs(h.spawned[0]!.session.id, report());
    expect(await expectStatus(call("POST", "/api/calendar/runs", {}, sized), 200)).toEqual({ skipped: "unchanged" });
    expect((await readRuns("?limit=1"))).toHaveLength(1);
    expect(await expectStatus(call("GET", `/api/calendar/runs/${started.runId}`), 200)).toMatchObject({ id: started.runId });
    await expectStatus(call("GET", "/api/calendar/runs/run_none"), 404);
    await expectStatus(call("GET", "/api/calendar/runs?limit=0"), 400);
  });
});

describe("what holds one", () => {
  it("is the daily cap, told to the operator once a day", async () => {
    settings.calendar.maxRunsPerUserPerDay = 1;
    const todo = await placedTodo("x");
    await appliedMove(todo);
    await change();
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "daily_cap" });
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "daily_cap" });
    expect(h.told).toHaveLength(1);
    expect(h.told[0]).toContain("your calendar");
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    await fireRun(h);
  });

  it("is the month's spend", async () => {
    settings.calendar.runs = { monthlyUsdPerUser: 0.4 };
    const todo = await placedTodo("x");
    const run = await appliedMove(todo);
    const { notifySessionSettled } = await import("../../sessions/settled-listeners.js");
    notifySessionSettled({ ...h.spawned[0]!.session, status: "idle", totalCost: 0.5 });
    expect((await readRuns())[0]).toMatchObject({ id: run.runId, status: "applied", costUsd: 0.5 });
    await change();
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "monthly_cost_cap" });
  });

  it("counts what a stopped run's last turn cost, recorded after the run closed, and keeps it when the session is deleted", async () => {
    settings.calendar.runs = { monthlyUsdPerUser: 0.4 };
    await placedTodo("x");
    const run = await fireRun(h);
    const { notifySessionSettled } = await import("../../sessions/settled-listeners.js");
    // A stop tells its listeners at once; the engine's turn ends, and is priced, after that.
    notifySessionSettled({ ...h.registry.getSession(run.sessionId)!, status: "interrupted" });
    expect((await readRuns())[0]).toMatchObject({ id: run.runId, status: "failed", costUsd: 0 });
    h.registry.recordTurnAccounting(run.sessionId, { cost: 0.5, numTurns: 1 });
    expect((await readRuns())[0]).toMatchObject({ id: run.runId, costUsd: 0.5 });
    await change();
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "monthly_cost_cap" });
    h.db.prepare("DELETE FROM sessions WHERE id = ?").run(run.sessionId);
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "monthly_cost_cap" });
  });

  it("counts a run once, though its record, its session and the ledger all have its cost", async () => {
    settings.calendar.runs = { monthlyUsdPerUser: 0.75 };
    await placedTodo("x");
    const run = await fireRun(h);
    h.registry.recordTurnAccounting(run.sessionId, { cost: 0.5, numTurns: 1 });
    const { notifySessionSettled } = await import("../../sessions/settled-listeners.js");
    notifySessionSettled({ ...h.registry.getSession(run.sessionId)!, status: "idle" });
    expect((await readRuns())[0]).toMatchObject({ id: run.runId, costUsd: 0.5 });
    await change();
    expect(await h.runs.fire("@operator", "hourly")).toHaveProperty("runId");
  });

  it("is a model whose price is not known, with a monthly limit to apply, named to the owner and, once a day, to the operator", async () => {
    settings.model = "claude-mystery";
    settings.calendar.runs = { monthlyUsdPerUser: 10 };
    await placedTodo("x");
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "unpriced_model" });
    expect(await h.runs.fire("@operator", "manual")).toEqual({ skipped: "unpriced_model" });
    expect(h.spawned).toEqual([]);
    expect(h.told).toHaveLength(1);
    expect(h.told[0]).toContain("The price of the model claude-mystery is not known");
    const read = (url: string) => expectStatus(call("GET", url), 200);
    // The file is not at fault, so it has no problem and can still be changed.
    expect(await read("/api/calendar/settings")).toMatchObject({ configProblems: [], runsHeld: expect.stringContaining("claude-mystery") });
    const file = await read("/api/calendar/config");
    expect(file).toMatchObject({ problems: [], runsHeld: expect.stringContaining("monthly limit can't be applied") });
    await expectStatus(call("PUT", "/api/calendar/config", { text: "---\nhorizonDays: 7\n---\n", expectedVersion: file.version }), 200);
  });

  it("is not an unpriced model the operator allows, and the daily limit still applies to it", async () => {
    settings.model = "claude-mystery";
    settings.calendar = { ...settings.calendar, maxRunsPerUserPerDay: 1, runs: { allowUnpricedModels: true } };
    await placedTodo("x");
    const run = await fireRun(h);
    await submitAs(run.sessionId, report());
    // Null and not left out: the settings page offers the operator's switch only where the gateway says this.
    for (const url of ["/api/calendar/settings", "/api/calendar/config"]) {
      expect(await expectStatus(call("GET", url), 200), url).toHaveProperty("runsHeld", null);
    }
    await change();
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "daily_cap" });
  });

  it.each([
    [{ engine: "claude", model: "opus" }, null],
    [{ engine: "claude", model: "ollama/qwen3" }, null],
    [{ engine: "opencode", model: "some-provider/new-model" }, null],
    [{ engine: "claude", model: "claude-unheard-of" }, "claude-unheard-of"],
    // With no model of its own, a turn is on the engine's.
    [{ engine: "claude", model: undefined }, "claude-mystery"],
  ])("counts the cost of %j, or names what it cannot", async (runner, named) => {
    const { unpricedProblem } = await import("../runs/gates.js");
    settings.model = "claude-mystery";
    settings.calendar.runs = { monthlyUsdPerUser: 10 };
    const problem = unpricedProblem(runConfig(), { employee: undefined, effort: undefined, ...runner });
    if (named) expect(problem).toContain(`the model ${named} is not known`);
    else expect(problem).toBeNull();
  });

  it("is the instance's concurrency, which keeps the run owed", async () => {
    settings.calendar.runs = { concurrency: 0 };
    await placedTodo("x");
    expect(await h.runs.fire("@operator", "edit")).toEqual({ skipped: "concurrency" });
    expect(requested()).not.toBeNull();
    expect(h.told).toEqual([]);
  });

  it("is an engine a run cannot be confined on", async () => {
    await placedTodo("x");
    const options = (h.runs as any).options;
    options.job = () => ({ engine: "codex" });
    try {
      expect(await h.runs.fire("@operator", "manual")).toEqual({ skipped: "engine_unavailable" });
    } finally {
      options.job = undefined;
    }
  });

  it("is a problem in the config file", async () => {
    await placedTodo("x");
    writeConfigFile("---\nengine: codex\n---\n");
    expect(await h.runs.fire("@operator", "manual")).toEqual({ skipped: "config_problem" });
    writeConfigFile("---\nsurprise: 1\n---\n");
    expect(await h.runs.fire("@operator", "manual")).toEqual({ skipped: "config_problem" });
  });
});

describe("what closes one", () => {
  it("changes nothing once its calendar has been turned off", async () => {
    const todo = await placedTodo("x");
    const [block] = await blocksOf(todo);
    const run = await fireRun(h);
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    const refused = await submitAs(run.sessionId, report([move(todo, block!.id, "14:00", "15:00")]), 409);
    expect(refused.code).toBe("calendar_not_enabled");
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    expect(spans(await blocksOf(todo))).toEqual(spans([block!]));
  });

  it("is its deadline, which stops the session and takes nothing more", async () => {
    settings.calendar.runs = { deadlineMin: 0.002 };
    await placedTodo("x");
    const run = await fireRun(h);
    await vi.waitFor(() => expect(rows()[0]).toMatchObject({ status: "failed", fail: "deadline" }));
    expect(h.stopped).toEqual([run.sessionId]);
    await submitAs(run.sessionId, report(), 409);
  });

  it("is its deadline when a late submit finds it first", async () => {
    await placedTodo("x");
    const run = await fireRun(h);
    vi.setSystemTime(new Date(at(MONDAY, "08:16")));
    await submitAs(run.sessionId, report(), 409);
    expect(rows()[0]).toMatchObject({ status: "failed", fail: "deadline" });
    expect(h.stopped).toEqual([run.sessionId]);
  });

  it("is its session coming to rest with nothing submitted", async () => {
    const { notifySessionSettled } = await import("../../sessions/settled-listeners.js");
    await placedTodo("x");
    await fireRun(h);
    notifySessionSettled({ ...h.spawned[0]!.session, status: "waiting", totalCost: 0.1 });
    expect(rows()[0]).toMatchObject({ status: "running" });
    notifySessionSettled({ ...h.spawned[0]!.session, status: "idle", totalCost: 0.2 });
    expect(rows()[0]).toMatchObject({ status: "failed", fail: "no_submit" });
    await change();
    await fireRun(h);
    notifySessionSettled({ ...h.spawned[1]!.session, status: "error", totalCost: 0 });
    expect(rows().at(-1)).toMatchObject({ status: "failed", fail: "session_error" });
  });

  it.each(["TOOLS_NOT_ATTACHED", "TRY_LATER"] as const)("says its tools did not attach when that is why its session failed: %s", async (words) => {
    const { notifySessionSettled } = await import("../../sessions/settled-listeners.js");
    const { TOOLS_NOT_ATTACHED } = await import("../../sessions/held/handover.js");
    // A board member's run is held, and what its session says is the held chat's own words.
    const { TRY_LATER } = await import("../../sessions/held/failure.js");
    const lastError = { TOOLS_NOT_ATTACHED, TRY_LATER }[words];
    await placedTodo("x");
    await fireRun(h);
    notifySessionSettled({ ...h.spawned[0]!.session, status: "error", lastError, totalCost: 0 });
    expect(rows()[0]).toMatchObject({ status: "failed", fail: "session_error" });
    const { readRun } = await import("../runs/store.js");
    const id = h.db.prepare("SELECT id FROM calendar_runs").pluck().get() as string;
    expect(readRun(h.db, id)).toMatchObject({ failReason: "tools_missing", summary: TOOLS_NOT_ATTACHED });
  });

  it("is a session that was refused or never dispatched", async () => {
    await placedTodo("x");
    settings.spawn = "refused";
    await h.runs.fire("@operator", "manual");
    expect(rows()[0]).toMatchObject({ status: "refused" });
    settings.spawn = "undispatched";
    await h.runs.fire("@operator", "manual");
    expect(rows()[1]).toMatchObject({ status: "failed", fail: "session_error" });
  });

  it("is a restart", async () => {
    await placedTodo("x");
    const run = await fireRun(h);
    h.runs.stop();
    h.runs.start();
    expect(rows()[0]).toMatchObject({ status: "interrupted" });
    await submitAs(run.sessionId, report(), 409);
  });
});

describe("undoing a run", () => {
  const undo = (runId: string, status = 200) => expectStatus(call("POST", `/api/calendar/runs/${runId}/undo`, {}, sized), status);

  it("puts back what it moved, removed, added and estimated", async () => {
    const moved = await placedTodo("moved");
    const removed = await placedTodo("removed");
    const guessed = await placedTodo("guessed", {});
    const [a] = await blocksOf(moved);
    const [b] = await blocksOf(removed);
    const before = spans([a!, b!]);
    const run = await fireRun(h);
    await submitAs(run.sessionId, report([
      move(moved, a!.id, "14:00", "15:00"),
      { op: "remove", todoId: removed, blockId: b!.id, why: "Not today" },
      { op: "estimate", todoId: guessed, estimateMin: 90, why: "Bigger" },
    ]));

    const done = await undo(run.runId);
    expect(done.notRestored).toEqual([]);
    expect(done.restored.map((item: { op: string }) => item.op).sort()).toEqual(["estimate", "move", "remove"]);
    expect(spans([...await blocksOf(moved), ...await blocksOf(removed)])).toEqual(before);
    expect(await expectStatus(call("GET", `/api/work-items/${guessed}/schedule`), 200))
      .toMatchObject({ estimateKind: "default" });
    expect((await readRuns())[0]).toMatchObject({ status: "undone" });
    expect((await undo(run.runId, 409)).code).toBe("calendar_run_not_undoable");
    // Taking a run back is not a change to plan again for.
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "unchanged" });
  });

  it("leaves what changed since, and says so", async () => {
    const todo = await placedTodo("x");
    const run = await appliedMove(todo);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${run.block.id}`,
      { start: at(MONDAY, "11:00"), end: at(MONDAY, "12:00") }), 200);
    const done = await undo(run.runId);
    expect(done.restored).toEqual([]);
    expect(done.notRestored).toEqual([expect.objectContaining({ op: "move", todoId: todo })]);
    expect(spans(await blocksOf(todo))).toEqual(["04 11:00-12:00"]);
  });

  it("leaves the time of a Todo done since where the run put it", async () => {
    const todo = await placedTodo("x");
    const [block] = await blocksOf(todo);
    const run = await fireRun(h);
    await submitAs(run.sessionId, report([
      { op: "remove", todoId: todo, blockId: block!.id, why: "Later" },
      { op: "place", todoId: todo, start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00"), why: "Quieter" },
    ]));
    expect(spans(await blocksOf(todo))).toEqual(["04 16:00-17:00"]);
    (await import("../../work-items/transitions.js")).transition(todo, "done", "operator", { human: true, manual: true });
    const done = await undo(run.runId);
    expect(done.restored).toEqual([]);
    expect(done.notRestored).toContainEqual(expect.objectContaining({ op: "place", reason: "The Todo is closed" }));
    expect(spans(await blocksOf(todo))).toEqual(["04 16:00-17:00"]);
  });

  it("takes back only the last applied run, and none while one is running", async () => {
    const todo = await placedTodo("x");
    const first = await appliedMove(todo);
    await change();
    const second = await fireRun(h);
    expect((await undo(first.runId, 409)).code).toBe("calendar_run_in_progress");
    await submitAs(second.sessionId, report());
    expect((await undo(first.runId, 409)).code).toBe("calendar_run_not_latest");
  });
});

describe("private boards (FR-073)", () => {
  /** A block on the operator's calendar for a Todo of a board that is another person's alone. */
  async function hiddenTodo() {
    const id = await placedTodo("zebrafish plan", { estimateMin: 60 }, { department: "home" });
    makePrivate(h.db, "home", { personalOwner: "user:someone", changedBy: "user:someone" });
    return id;
  }

  const leaks = (body: unknown, id: string) => {
    const text = JSON.stringify(body);
    return text.includes("zebrafish") || new RegExp(`${id}(?!\\d)`).test(text);
  };

  it("tells a run the kind of each blocked time and the note that is the row's own", async () => {
    await placedTodo("open work");
    const make = (fields: Record<string, unknown>) => expectStatus(call("POST", "/api/calendar/busy", fields), 201);
    await make({ kind: "block", note: "deep work", start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") });
    await make({ kind: "event", title: "Standup", start: at(MONDAY, "15:00"), end: at(MONDAY, "15:30") });
    await make({ title: "Dentist", start: at(MONDAY, "16:00"), end: at(MONDAY, "16:30") });
    const told = await contextOf((await fireRun(h)).sessionId);
    const rows = told.busy.map((entry: { kind: string; note?: string }) => [entry.kind, entry.note ?? null]);
    expect(rows).toEqual(expect.arrayContaining([["block", "deep work"], ["event", null], ["unavailable", null]]));
  });

  it("tells a run only that the time is busy", async () => {
    const open = await placedTodo("open work");
    const secret = await hiddenTodo();
    const run = await fireRun(h);
    const told = await contextOf(run.sessionId);
    expect(leaks(told, secret)).toBe(false);
    expect(told.blocks).toContainEqual(expect.objectContaining({ busy: true }));
    expect(told.todos.map((entry: { todoId: string }) => entry.todoId)).toEqual([open]);
    const reply = await submitAs(run.sessionId, report([{ op: "estimate", todoId: secret, estimateMin: 30, why: "x" }]));
    expect(reply.applied).toEqual([]);
    expect(reply.rejected).toEqual([expect.objectContaining({ rule: "FR-020" })]);
  });

  it.each([
    ["the Todo a change is for", (secret: string) => [{ op: "estimate", todoId: secret, estimateMin: 30, why: "x" }]],
    ["a change's reason", (secret: string, open: string) => [{ op: "estimate", todoId: open, estimateMin: 30, why: secret }]],
  ] as const)("does not name the board in a submit reply that repeats %s", async (_what, changes) => {
    const open = await placedTodo("open work");
    const secret = await hiddenTodo();
    const run = await fireRun(h);
    await contextOf(run.sessionId);
    const reply = await submitAs(run.sessionId, report(changes(secret, open)));
    expect(JSON.stringify(reply)).toContain(secret);
    expect(reply).not.toHaveProperty("privateNotice");
    expect(JSON.stringify(reply)).not.toContain("home");
  });

  const marks = (sessionId: string) =>
    h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ? ORDER BY department").pluck().all(sessionId);

  it("marks the run's session with each private board it was shown, and no other", async () => {
    await placedTodo("zebrafish mine", { estimateMin: 60 }, { department: "home" });
    await placedTodo("zebrafish theirs", { estimateMin: 60 }, { department: "theirs" });
    makePrivate(h.db, "home", { personalOwner: "@operator" });
    makePrivate(h.db, "theirs", { personalOwner: "user:someone", changedBy: "user:someone" });
    const run = await fireRun(h);
    expect(marks(run.sessionId)).toEqual([]);
    await contextOf(run.sessionId);
    expect(marks(run.sessionId)).toEqual(["home"]);
  });

  it("keeps a run's transcript and words from whoever is not on a board it was shown", async () => {
    const open = await placedTodo("open work");
    await placedTodo("zebrafish plan", { estimateMin: 60 }, { department: "home" });
    makePrivate(h.db, "home", { personalOwner: "@operator" });
    const [a] = await blocksOf(open);
    const run = await fireRun(h);
    await contextOf(run.sessionId);
    // No change names the private Todo: only what the session was shown says the words may carry it.
    await submitAs(run.sessionId, { summary: "Left room for the zebrafish plan.", changes: [move(open, a!.id, "14:00", "15:00")] });
    expect((await readRuns())[0]!.summary).toContain("zebrafish");

    const outsider = h.registry.createSession({ engine: "codex", source: "web", sourceRef: "web:outsider", employee: "route-worker" } as never);
    const headers = await asSession(outsider.id);
    // The session holds no Todo: the mark alone tells B1's readable check that its transcript carries private work.
    const { Visibility } = await import("../privacy/readable.js");
    const readsTranscript = (reader: ConstructorParameters<typeof Visibility>[1]) =>
      new Visibility(h.db, reader).canReadContent({ sessions: [{ id: run.sessionId }] });
    expect(readsTranscript({ kind: "person", slots: ["@operator"] })).toBe(true);
    expect(readsTranscript({ kind: "session", sessionId: outsider.id, employee: "route-worker" })).toBe(false);
    const list = await expectStatus(call("GET", "/api/calendar/runs?owner=@operator", undefined, headers), 200);
    const one = await expectStatus(call("GET", `/api/calendar/runs/${run.runId}`, undefined, headers), 200);
    for (const view of [list.runs[0], one]) {
      expect(view.summary).toBeNull();
      expect(view.changes.map((item: { todoId: string; why: string }) => [item.todoId, item.why])).toEqual([[open, ""]]);
      // The blocks' images carry the same words.
      expect(view.changes.map((item: { before: { reason: string }; after: { reason: string } }) => [item.before.reason, item.after.reason])).toEqual([["", ""]]);
    }
    // And so does the block as a write on it answers.
    const written = await expectStatus(call("PATCH", `/api/calendar/blocks/${a!.id}`, { pinned: false }, { ...headers, ...sized }), 200);
    expect(written.block.reason).toBe("");
    // The same words are on the block the run moved, and in the calendar's list of what changed.
    const words = (await readRuns())[0]!.changes[0]!.why;
    expect(JSON.stringify(await readCalendar(MONDAY, "2027-01-17"))).toContain(words);
    const theirs = await expectStatus(call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-17`, undefined, headers), 200);
    expect(JSON.stringify(theirs)).toContain(open);
    expect(JSON.stringify(theirs)).not.toContain(words);
  });

  /**
   * A run, shown a private board `route-worker` is granted, moves an open block and says why. The private Todo then
   * leaves the calendar, so nothing but the run's words carries it.
   */
  async function wordedRun() {
    const open = await placedTodo("open work");
    const secret = await placedTodo("zebrafish plan", { estimateMin: 60 }, { department: "home" });
    makePrivate(h.db, "home", { personalOwner: "@operator" });
    grantEmployee(h.db, "home", "route-worker");
    const [a] = await blocksOf(open);
    const run = await fireRun(h);
    await contextOf(run.sessionId);
    const words = "After the zebrafish plan";
    await submitAs(run.sessionId, report([{ ...move(open, a!.id, "14:00", "15:00"), why: words }]));
    h.db.prepare("DELETE FROM calendar_work_blocks WHERE todo_id = ?").run(secret);
    h.db.prepare("DELETE FROM calendar_changes WHERE entity_id <> ?").run(a!.id);
    h.db.prepare("UPDATE work_items SET status = 'cancelled' WHERE id = ?").run(secret);
    // Its time was never open as far as these tests go: the run's block stays where the run put it.
    h.repair.settle("@operator");
    expect(JSON.stringify(await readCalendar(MONDAY, "2027-01-17"))).not.toContain(secret);
    return { open, blockId: a!.id as string, runId: run.runId as string, words };
  }

  type Worded = Awaited<ReturnType<typeof wordedRun>>;

  const reader = async (name: string) => {
    const session = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${name}`, employee: "route-worker" } as never);
    return { id: session.id, headers: await asSession(session.id) };
  };
  const calendarAs = (headers: Record<string, string>) =>
    expectStatus(call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-17`, undefined, headers), 200);

  it("marks a session, and tells it, whichever way it is given a run's words", async () => {
    const { blockId, runId, words } = await wordedRun();
    const ways: Array<[string, (headers: Record<string, string>) => Promise<unknown>]> = [
      ["the calendar", calendarAs],
      ["a write of the block", (headers) => expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, { pinned: false }, { ...headers, ...sized }), 200)],
      ["the list of runs", (headers) => expectStatus(call("GET", "/api/calendar/runs?owner=@operator", undefined, headers), 200)],
      ["one run", (headers) => expectStatus(call("GET", `/api/calendar/runs/${runId}`, undefined, headers), 200)],
    ];
    for (const [way, ask] of ways) {
      const who = await reader(way);
      const reply = await ask(who.headers) as { privateNotice?: string };
      expect(JSON.stringify(reply), way).toContain(words);
      expect(marks(who.id), way).toEqual(["home"]);
      expect(reply.privateNotice, way).toContain('"home"');
    }
  });

  it("marks a session given a run's words by the list of what changed alone", async () => {
    const { blockId, words } = await wordedRun();
    h.db.prepare("UPDATE calendar_work_blocks SET run_id = NULL, reason = '' WHERE id = ?").run(blockId);
    const who = await reader("changes");
    const reply = await calendarAs(who.headers);
    expect(JSON.stringify(reply.changedSinceSeen)).toContain(words);
    expect(marks(who.id)).toEqual(["home"]);
  });

  it.each(["move", "remove"])("keeps a run's words to their readers when undoing a later run's %s puts them back", async (op) => {
    const { open, blockId, words } = await wordedRun();
    await change();
    const second = await fireRun(h);
    // The later run is shown nothing private, so its own id on the block would let anyone read.
    const later = op === "move" ? move(open, blockId, "16:00", "17:00") : { op, todoId: open, blockId, why: "Not today" };
    await submitAs(second.sessionId, report([later]));
    await expectStatus(call("POST", `/api/calendar/runs/${second.runId}/undo`, {}, sized), 200);
    expect(JSON.stringify(await readCalendar(MONDAY, "2027-01-17"))).toContain(words);
    h.db.prepare("DELETE FROM board_employee_grants").run();
    const outsider = await reader("outsider");
    expect(JSON.stringify((await calendarAs(outsider.headers)).blocks)).not.toContain(words);
  });

  const undoOne = async (id: unknown) => expectStatus(call("POST", `/api/calendar/changes/${id}/undo`, {}, sized), 200);
  const lastChange = (blockId: string, where = "1 = 1") =>
    h.db.prepare(`SELECT id FROM calendar_changes WHERE entity_id = ? AND ${where} ORDER BY rowid DESC`).pluck().get(blockId);
  const blockAs = async (who: Record<string, string>, blockId: string) =>
    (await calendarAs(who)).blocks.find((block: { id: string }) => block.id === blockId);

  it.each([
    ["moved", { start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00") }], ["pinned", { pinned: true }],
  ])("keeps a run's words to their readers when a block a person %s is put back", async (_how, patch) => {
    const { blockId, runId, words } = await wordedRun();
    await expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, patch, sized), 200);
    await undoOne(lastChange(blockId));
    expect(h.db.prepare("SELECT run_id, reason FROM calendar_work_blocks WHERE id = ?").get(blockId)).toEqual({ run_id: runId, reason: words });
    h.db.prepare("DELETE FROM board_employee_grants").run();
    expect(await blockAs((await reader("outsider")).headers, blockId)).toMatchObject({ reason: "", reasonWithheld: true });
  });

  it.each([
    ["the run is gone", (_blockId: string, runId: string) => void h.db.prepare("DELETE FROM calendar_runs WHERE id = ?").run(runId)],
    ["the change does not say whose they are", (blockId: string) =>
      void h.db.prepare("UPDATE calendar_changes SET before = json_remove(before, '$.runId') WHERE entity_id = ? AND after IS NULL").run(blockId)],
  ])("puts a block back without a run's words when %s", async (_why, lose) => {
    const { blockId, runId, words } = await wordedRun();
    await expectStatus(call("DELETE", `/api/calendar/blocks/${blockId}`, {}, sized), 200);
    lose(blockId, runId);
    await undoOne(lastChange(blockId, "after IS NULL"));
    expect(h.db.prepare("SELECT run_id, reason FROM calendar_work_blocks WHERE id = ?").get(blockId)).toEqual({ run_id: null, reason: "Undone" });
    expect(JSON.stringify((await calendarAs((await reader("anyone")).headers)).blocks)).not.toContain(words);
  });

  it("does so when undoing a later run would put an earlier one's words back and that one is gone", async () => {
    const { open, blockId, runId } = await wordedRun();
    await change();
    const second = await fireRun(h);
    await submitAs(second.sessionId, report([move(open, blockId, "16:00", "17:00")]));
    h.db.prepare("DELETE FROM calendar_runs WHERE id = ?").run(runId);
    await expectStatus(call("POST", `/api/calendar/runs/${second.runId}/undo`, {}, sized), 200);
    expect(h.db.prepare("SELECT run_id, reason FROM calendar_work_blocks WHERE id = ?").get(blockId)).toEqual({ run_id: null, reason: "Run undone" });
  });

  it.each([
    ["a person removed its block", async ({ blockId }: Worded) => {
      await expectStatus(call("DELETE", `/api/calendar/blocks/${blockId}`, {}, sized), 200);
    }],
    ["undoing the run took away a block it had added", async ({ open, blockId, runId }: Worded) => {
      // The run's change becomes one that placed the block.
      const [change] = JSON.parse(h.db.prepare("SELECT changes FROM calendar_runs WHERE id = ?").pluck().get(runId) as string);
      h.db.prepare("UPDATE calendar_runs SET changes = ? WHERE id = ?").run(JSON.stringify([{ ...change, op: "place", before: null }]), runId);
      await expectStatus(call("POST", `/api/calendar/runs/${runId}/undo`, {}, sized), 200);
      expect((await blocksOf(open)).map((block) => block.id)).not.toContain(blockId);
    }],
  ])("keeps a run's words to their readers when %s and that is undone", async (_how, remove) => {
    const run = await wordedRun();
    const { blockId, runId, words } = run;
    const removal = () => lastChange(blockId, "after IS NULL");
    const told = (who: Record<string, string>) => blockAs(who, blockId);
    /** What an employee off the private board is told: never the words, whether the block is there or not. */
    const offTheBoard = async (name: string, there: boolean) => {
      h.db.prepare("DELETE FROM board_employee_grants").run();
      const outsider = await reader(`${name} outsider`);
      const block = await told(outsider.headers);
      if (there) expect(block).toMatchObject({ reason: "", reasonWithheld: true });
      else expect(block).toBeUndefined();
      const listed = await expectStatus(call("GET", "/api/calendar/changes?owner=@operator", undefined, outsider.headers), 200);
      expect(JSON.stringify([await calendarAs(outsider.headers), listed])).not.toContain(words);
      expect(listed.changes.flatMap((change: { before: object; after: object }) => [change.before, change.after]).some((image: object | null) => image && "runId" in image)).toBe(false);
      expect(marks(outsider.id)).toEqual([]);
    };
    await offTheBoard("before", true);
    await remove(run);
    await offTheBoard("removed", false);
    // What was placed for the Todo since would leave the block nothing to do.
    h.db.prepare("DELETE FROM calendar_work_blocks WHERE todo_id = ?").run(run.open);
    const check = async (name: string) => {
      expect(h.db.prepare("SELECT run_id FROM calendar_work_blocks WHERE id = ?").pluck().get(blockId)).toBe(runId);
      grantEmployee(h.db, "home", "route-worker");
      const insider = await reader(`${name} insider`);
      expect((await told(insider.headers)).reason).toBe(words);
      expect(marks(insider.id)).toEqual(["home"]);
      await offTheBoard(name, true);
    };
    await undoOne(removal());
    await check("once");
    // Taken away again by undoing that, and brought back a second time.
    await undoOne(lastChange(blockId, "before IS NULL"));
    await undoOne(removal());
    await check("twice");
  });

  it("gives a member's run the titles their own boards give them, and no other", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const member = createUser(h.db, { email: "rae@example.test", displayName: "Rae", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    upsertGrant(h.db, { userId: member.id, department: "platform", role: "collaborator", grantedBy: "@operator" });
    const owner = `user:${member.id}`;
    const mine = async (title: string) => {
      const id = await placedTodo(title, { estimateMin: 60 }, { department: "platform" });
      const item = (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
      await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: owner, expectedVersion: item.version }), 200);
      await settle();
      return id;
    };
    const { updateOwnerSettings } = await import("../store.js");
    updateOwnerSettings(h.db, owner, { enabled: true }, h.context.getConfig());
    const held = await mine("granted pelican");
    const gone = await mine("zebrafish elsewhere");
    // It leaves for a board that is not private and that they hold no role on.
    h.db.prepare("UPDATE work_items SET department = 'design' WHERE id = ?").run(gone);
    const run = await fireRun(h, owner);
    const told = await contextOf(run.sessionId);
    expect(told.todos.map((entry: { todoId: string }) => entry.todoId)).toEqual([held]);
    expect(JSON.stringify(told)).not.toContain("zebrafish");
  });

  it("does not name a board a member is off in their run's submit reply", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const { updateOwnerSettings } = await import("../store.js");
    const member = createUser(h.db, { email: "kit@example.test", displayName: "Kit", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    const { upsertGrant } = await import("../../accounts/board-members.js");
    upsertGrant(h.db, { userId: member.id, department: "platform", role: "collaborator", grantedBy: "@operator" });
    const owner = `user:${member.id}`;
    updateOwnerSettings(h.db, owner, { enabled: true }, h.context.getConfig());
    const mine = await placedTodo("open work", { estimateMin: 60 }, { department: "platform" });
    const { version } = (await expectStatus(call("GET", `/api/work-items/${mine}`), 200)).workItem;
    await expectStatus(call("PATCH", `/api/work-items/${mine}`, { humanAssignee: owner, expectedVersion: version }), 200);
    await settle();
    const secret = await placedTodo("zebrafish plan", { estimateMin: 60 }, { department: "home" });
    makePrivate(h.db, "home", { personalOwner: "user:someone", changedBy: "user:someone" });
    const run = await fireRun(h, owner);
    await contextOf(run.sessionId);
    const reply = await submitAs(run.sessionId, report([{ op: "estimate", todoId: secret, estimateMin: 30, why: "x" }]));
    expect(JSON.stringify(reply)).toContain(secret);
    expect(reply).not.toHaveProperty("privateNotice");
    expect(JSON.stringify(reply)).not.toContain("home");
  });

  it.each([
    ["what is on the calendar is brought up to date", "beforeRun"],
    ["its session is being started", "spawn"],
  ] as const)("keeps no run open for a member whose account is deleted while %s", async (_when, step) => {
    const { createUser, deleteUser } = await import("../../accounts/users.js");
    const { updateOwnerSettings } = await import("../store.js");
    const { CalendarRuns } = await import("../runs/service.js");
    const member = createUser(h.db, { email: `${step}@example.test`, displayName: "Sol", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    const owner = `user:${member.id}`;
    updateOwnerSettings(h.db, owner, { enabled: true }, h.context.getConfig());
    const { upsertGrant } = await import("../../accounts/board-members.js");
    upsertGrant(h.db, { userId: member.id, department: "platform", role: "collaborator", grantedBy: "@operator" });
    const id = await placedTodo("theirs", { estimateMin: 60 }, { department: "platform" });
    const item = (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
    await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: owner, expectedVersion: item.version }), 200);
    await settle();
    const goes = () => { deleteUser(h.db, member.id); runs.forget(owner); };
    const stopped: string[] = [];
    const runs: InstanceType<typeof CalendarRuns> = new CalendarRuns({
      config: () => h.context.getConfig(), repair: () => h.repair, announce: () => undefined,
      stopSession: (sessionId) => void stopped.push(sessionId),
      beforeRun: async () => { if (step === "beforeRun") goes(); },
      spawn: async (input) => {
        if (step === "spawn") goes();
        const session = h.registry.createSession({ engine: "claude", source: "calendar", sourceRef: input.provenance!.sourceRef, sessionKey: input.provenance!.sourceRef } as never);
        input.onCreated?.(session.id);
        return { ok: true, session, dispatched: true };
      },
    });
    await runs.fire(owner, "manual");
    runs.stop();
    const left = h.db.prepare("SELECT status, session_id AS sessionId FROM calendar_runs WHERE owner = ?").all(owner) as Array<{ status: string; sessionId: string }>;
    if (step === "beforeRun") expect(left).toEqual([]);
    else {
      expect(left).toEqual([{ status: "interrupted", sessionId: expect.any(String) }]);
      // The session came up after its run was closed: it is stopped all the same.
      expect(stopped).toEqual([left[0]!.sessionId]);
    }
  });

  it("leaves private work out of a run's record", async () => {
    const open = await placedTodo("open work");
    const todo = await placedTodo("zebrafish plan", { estimateMin: 60 }, { department: "home" });
    const [a] = await blocksOf(open);
    const [b] = await blocksOf(todo);
    const run = await fireRun(h);
    await submitAs(run.sessionId, {
      summary: "Moved the zebrafish plan.",
      changes: [move(open, a!.id, "14:00", "15:00"), move(todo, b!.id, "15:00", "16:00")],
    });
    expect((await readRuns())[0]!.changes).toHaveLength(2);
    makePrivate(h.db, "home", { personalOwner: "user:someone", changedBy: "user:someone" });
    const list = await readRuns();
    const one = await expectStatus(call("GET", `/api/calendar/runs/${run.runId}`), 200);
    for (const view of [list[0]!, one]) {
      expect(leaks(view, todo)).toBe(false);
      expect(view.summary).toBeNull();
      expect(view.changes.map((item: { todoId: string }) => item.todoId)).toEqual([open]);
    }
    const done = await expectStatus(call("POST", `/api/calendar/runs/${run.runId}/undo`, {}, sized), 200);
    expect(leaks(done, todo)).toBe(false);
  });
});
