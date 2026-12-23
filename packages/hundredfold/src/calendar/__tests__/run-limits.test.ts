import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, fireRun, home, settings, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { calendarConfigProblems } from "../../shared/calendar-config.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * The limits on runs and the switch that turns them off. Each rule here fails on the base: there, no limit is $10 a month,
 * a model with no price always holds a run, and the only setting that stops a run is the hourly one.
 */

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
  settings.beforeRun = undefined;
  fs.rmSync(path.join(home, "calendar"), { recursive: true, force: true });
});

const file = () => path.join(home, "calendar", "operator.md");
const writeFile = (yaml: string) => {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), `---\n${yaml}\n---\n`);
};
const rows = () => h.db.prepare("SELECT status, skip_reason AS skip FROM calendar_runs ORDER BY rowid").all();
const requested = () => h.db.prepare("SELECT run_requested_at FROM calendar_owners WHERE owner = '@operator'").pluck().get() as string | null;
const readConfig = async () => expectStatus(call("GET", "/api/calendar/config"), 200);

/** A Todo placed, with no run owed for having made it. */
async function placedTodo(title = "x") {
  const id = await planned(title, { estimateMin: 60 });
  await settle();
  h.db.prepare("UPDATE calendar_owners SET run_requested_at = NULL").run();
  return id;
}

/** Spend money this month: a run that closed, with its cost recorded. */
function spent(usd: number, extra: Partial<{ model: string; engine: string; cost: number | null; status: string }> = {}) {
  h.db.prepare(
    `INSERT INTO calendar_runs (id, owner, "trigger", status, started_at, cost_usd, model, engine, fingerprint)
     VALUES (?, '@operator', 'manual', ?, ?, ?, ?, ?, 'f')`,
  ).run(`car_${Math.random().toString(16).slice(2)}`, extra.status ?? "applied", at("2027-01-02", "07:00"),
    extra.cost === undefined ? usd : extra.cost, extra.model ?? "opus", extra.engine ?? "claude");
}

describe("the monthly cost limit", () => {
  it("is none when the config does not set one, however much has been spent", async () => {
    await placedTodo();
    spent(500);
    const reply = await readConfig();
    expect(reply.caps.monthlyUsd).toEqual({ used: 500, limit: null });
    expect(await h.runs.fire("@operator", "manual")).toHaveProperty("runId");
  });

  it("is none for null, which is how the screen goes back to it", async () => {
    settings.calendar.runs = { monthlyUsdPerUser: null };
    await placedTodo();
    spent(500);
    expect((await readConfig()).caps.monthlyUsd.limit).toBeNull();
    expect(await h.runs.fire("@operator", "manual")).toHaveProperty("runId");
  });

  it("is a limit when it is set, and 0 stops every run", async () => {
    settings.calendar.runs = { monthlyUsdPerUser: 0 };
    await placedTodo();
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "monthly_cost_cap" });
    expect(h.spawned).toEqual([]);
    expect((await readConfig()).caps.monthlyUsd).toEqual({ used: 0, limit: 0 });
  });

  it("stops at the limit it is given, and says so once to the operator", async () => {
    settings.calendar.runs = { monthlyUsdPerUser: 4 };
    await placedTodo();
    spent(4);
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "monthly_cost_cap" });
    expect(h.told).toEqual([expect.stringContaining("the month's scheduler spend limit ($4)")]);
    expect((await readConfig()).caps.monthlyUsd).toEqual({ used: 4, limit: 4 });
  });

  it("takes null in config.yaml, and nothing else that is not a number", () => {
    expect(calendarConfigProblems({ runs: { monthlyUsdPerUser: null } })).toEqual([]);
    expect(calendarConfigProblems({ runs: { monthlyUsdPerUser: 0 } })).toEqual([]);
    expect(calendarConfigProblems({ runs: { monthlyUsdPerUser: "none" } })).toEqual([expect.stringContaining("a number of at least 0, or null")]);
    expect(calendarConfigProblems({ runs: { monthlyUsdPerUser: -1 } })).toEqual([expect.stringContaining("monthlyUsdPerUser")]);
  });
});

describe("a model with no known price (call C37, amended)", () => {
  const unpriced = () => {
    settings.model = "claude-mystery";
  };

  it.each([
    // [what the config says, whether a run is held]
    ["no limit, and nothing said", { }, false],
    ["no limit, allowed", { allowUnpricedModels: true }, false],
    ["no limit, and the file says false in so many words", { allowUnpricedModels: false }, true],
    ["a limit, and nothing said", { monthlyUsdPerUser: 5 }, true],
    ["a limit, allowed", { monthlyUsdPerUser: 5, allowUnpricedModels: true }, false],
    ["a limit, and false", { monthlyUsdPerUser: 5, allowUnpricedModels: false }, true],
    ["a limit of 0, and nothing said", { monthlyUsdPerUser: 0 }, true],
  ])("with %s", async (_what, runs, held) => {
    unpriced();
    settings.calendar.runs = runs;
    await placedTodo();
    const result = await h.runs.fire("@operator", "hourly");
    if (held) {
      expect(result).toEqual({ skipped: "unpriced_model" });
      expect(h.spawned).toEqual([]);
    } else {
      expect(result).toHaveProperty("runId");
    }
  });

  it("reports no held run while AI runs are off: none is asked for", async () => {
    unpriced();
    settings.calendar.runs = { monthlyUsdPerUser: 5 };
    writeFile("runs:\n  enabled: false");
    expect((await readConfig()).runsHeld).toBeNull();
    writeFile("runs:\n  enabled: true");
    expect((await readConfig()).runsHeld).toContain("monthly limit");
  });

  it("names the limit when there is one, and the operator's own word when there is not", async () => {
    unpriced();
    settings.calendar.runs = { monthlyUsdPerUser: 5 };
    expect((await readConfig()).runsHeld).toContain("the monthly limit can't be applied to it");
    settings.calendar.runs = { allowUnpricedModels: false };
    const said = (await readConfig()).runsHeld as string;
    expect(said).toContain("calendar.runs.allowUnpricedModels: false");
    expect(said).not.toContain("monthly limit");
  });
});

describe("what each person has spent this month", () => {
  it("is every person's for the operator, with the runs whose cost is not known", async () => {
    spent(0.25);
    spent(0, { model: "claude-mystery", cost: 0 });
    spent(0, { model: "claude-mystery", cost: null });
    // A run that is going has not cost anything yet, and a skipped one never started.
    spent(0, { status: "running", model: "claude-mystery", cost: null });
    spent(0, { status: "skipped" });
    const { spend } = await readConfig();
    expect(spend).toEqual([{ owner: "@operator", name: "You", runs: 4, costUsd: 0.25, runsCostUsd: 0.25, chatsCostUsd: 0, chats: 0, costUnknownRuns: 2 }]);
  });

  it("takes a run's cost from the turn ledger when the run did not record it, so a run is not told as cost not known", async () => {
    spent(0, { model: "claude-mystery", cost: null });
    const session = h.registry.createSession({ engine: "claude", source: "calendar", sourceRef: "ledger", sessionKey: "ledger" } as never);
    h.db.prepare("UPDATE calendar_runs SET session_id = ?").run(session.id);
    h.db.prepare("INSERT INTO engine_spend (session_id, engine, model, cost, at_ms) VALUES (?, 'claude', 'claude-mystery', 1.5, ?)").run(session.id, Date.parse(at("2027-01-02", "07:30")));
    expect((await readConfig()).spend).toEqual([expect.objectContaining({ runs: 1, costUsd: 1.5, costUnknownRuns: 0 })]);
  });

  it("does not count an opencode run that reached no model as unknown, even at nothing", async () => {
    spent(0, { engine: "opencode", model: "provider/new", cost: 0 });
    expect((await readConfig()).spend).toEqual([expect.objectContaining({ runs: 1, costUnknownRuns: 0 })]);
  });

  it("counts an opencode run whose turn reported tokens and no cost as unknown, unless the turn is recorded as free", async () => {
    // opencode leaves a turn's cost out when it is 0: tokens with no figure are an unknown cost, and a free model's turn carries a 0.
    const turn = (n: number, cost: number | null) => {
      spent(0, { engine: "opencode", model: "provider/model", cost: 0 });
      const session = h.registry.createSession({ engine: "opencode", source: "calendar", sourceRef: `oc-${n}`, sessionKey: `oc-${n}` } as never);
      h.db.prepare("UPDATE calendar_runs SET session_id = ? WHERE id = (SELECT id FROM calendar_runs WHERE session_id IS NULL ORDER BY rowid DESC LIMIT 1)").run(session.id);
      h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'opencode', 'provider/model', 'calendar', ?, 1, ?, 10, 2)")
        .run(`oc-turn-${n}`, session.id, Date.parse(at("2027-01-02", "07:30")), cost);
    };
    turn(1, null);
    expect((await readConfig()).spend).toEqual([expect.objectContaining({ runs: 1, costUnknownRuns: 1 })]);
    turn(2, 0);
    expect((await readConfig()).spend).toEqual([expect.objectContaining({ runs: 2, costUnknownRuns: 1 })]);
  });

  it("does not count an opencode run on a model known to be free as unknown, even when its turn was recorded with no cost by an earlier version", async () => {
    spent(0, { engine: "opencode", model: "ollama/llama3", cost: 0 });
    const session = h.registry.createSession({ engine: "opencode", source: "calendar", sourceRef: "oc-free", sessionKey: "oc-free" } as never);
    h.db.prepare("UPDATE calendar_runs SET session_id = ?").run(session.id);
    h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES ('oc-free-turn', ?, 'opencode', 'ollama/llama3', 'calendar', ?, 1, NULL, 10, 2)")
      .run(session.id, Date.parse(at("2027-01-02", "07:30")));
    expect((await readConfig()).spend).toEqual([expect.objectContaining({ runs: 1, costUnknownRuns: 0 })]);
  });
});

describe("AI runs off (call C75)", () => {
  const off = () => writeFile("runs:\n  enabled: false");

  it("is on when the file does not say, as it was", async () => {
    writeFile("horizonDays: 7");
    await placedTodo();
    expect((await readConfig()).settings.runs).toEqual({ enabled: true, hourly: true });
    expect(await h.runs.fire("@operator", "manual")).toHaveProperty("runId");
  });

  it("starts nothing from the hourly job, and records nothing", async () => {
    off();
    await placedTodo();
    expect(await h.runs.tick("hourly")).toContain("AI runs are off");
    expect(await h.runs.tick("manual")).toContain("AI runs are off");
    expect(h.spawned).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("starts nothing for a change that asks for one, and owes nothing afterwards", async () => {
    off();
    await placedTodo();
    h.runs.request("@operator", "edit");
    h.runs.request("@operator", "busy");
    h.runs.request("@operator", "time_off");
    expect(requested()).toBeNull();
    expect(h.runs.nextRunAt("@operator")).toBeNull();
    expect(h.spawned).toEqual([]);
  });

  it("forgets a run that was owed when it was switched off, and starts none when the timer fires", async () => {
    writeFile("horizonDays: 7");
    await placedTodo();
    h.runs.request("@operator", "edit");
    expect(requested()).not.toBeNull();
    off();
    expect(await h.runs.fire("@operator", "edit")).toEqual({ skipped: "runs_off" });
    expect(requested()).toBeNull();
    expect(rows()).toEqual([]);
  });

  it("reads nothing for a calendar whose runs are off: what comes from outside is not brought up to date", async () => {
    off();
    await placedTodo();
    const asked: string[] = [];
    settings.beforeRun = (owner) => void asked.push(owner);
    expect(await h.runs.fire("@operator", "manual")).toEqual({ skipped: "runs_off" });
    expect(asked).toEqual([]);
    // And the same calendar with them on is brought up to date, so the check above sees the hook at all.
    writeFile("runs:\n  enabled: true");
    expect(await h.runs.fire("@operator", "manual")).toHaveProperty("runId");
    expect(asked).toEqual(["@operator"]);
  });

  it("starts nothing when it is switched off while the calendar is being brought up to date", async () => {
    writeFile("runs:\n  enabled: true");
    await placedTodo();
    settings.beforeRun = () => off();
    expect(await h.runs.fire("@operator", "manual")).toEqual({ skipped: "runs_off" });
    expect(h.spawned).toEqual([]);
    expect(rows()).toEqual([]);
    expect(requested()).toBeNull();
  });

  it("tells the hourly job that AI runs are off, and not that no calendar is on", async () => {
    off();
    await placedTodo();
    expect(await h.runs.tick("hourly")).toBe("AI runs are off for every calendar that is turned on");
    expect(await h.runs.tick("manual")).toBe("AI runs are off for every calendar that is turned on");
  });

  it("says why Run now cannot, through the route and not as a failure", async () => {
    off();
    await placedTodo();
    const reply = await expectStatus(call("POST", "/api/calendar/runs", {}, { "content-length": "2" }), 200);
    expect(reply).toEqual({ skipped: "runs_off" });
    expect(h.spawned).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("goes on placing work: a new Todo still gets its block", async () => {
    off();
    const { blocksOf } = await import("./placement-harness.js");
    const id = await planned("still placed", { estimateMin: 60 });
    await settle();
    expect(await blocksOf(id)).toHaveLength(1);
    expect(h.spawned).toEqual([]);
  });

  it("starts runs again as soon as it is switched back on", async () => {
    off();
    await placedTodo();
    expect(await h.runs.fire("@operator", "manual")).toEqual({ skipped: "runs_off" });
    writeFile("runs:\n  enabled: true");
    const run = await fireRun(h);
    expect(run.runId).toBeTruthy();
  });

  it("says no calendar is turned on only when none is", async () => {
    off();
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    expect(await h.runs.tick("hourly")).toBe("no calendar is turned on");
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    expect(await h.runs.tick("hourly")).toBe("AI runs are off for every calendar that is turned on");
  });

  it("is not what the hourly switch does: that leaves the runs a change or Run now asks for", async () => {
    writeFile("runs:\n  hourly: false");
    await placedTodo();
    expect(await h.runs.tick("hourly")).toBe("the hourly check is off for every calendar that is turned on");
    expect(await h.runs.fire("@operator", "manual")).toHaveProperty("runId");
  });
});
