import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "../../../accounts/users.js";
import { initDb } from "../../../shared/db.js";
import type { EngineResult, EngineRunOpts, HundredfoldConfig } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { chatTurnsWithoutCost, spendOfPerson } from "../../../calendar/runs/spend.js";
import { createSession, deleteSession, recordTurnAccounting } from "../../registry.js";
import { accountingOf } from "../../turn/accounting.js";
import { applyTurnCost } from "../../../engines/claude-turn-cost.js";
import { OpencodeTurn } from "../../../engines/opencode-turn.js";
import { timedEngine } from "../../run-timed.js";
import { removeHeldFolders } from "../folder.js";
import { unknownTurnsOf } from "../allowance-check.js";
import { allowMember, turnOffMember } from "../member-allowance.js";
import { writeGate } from "../version-gate.js";
import { setDiscoveredClaudeModelsForTest } from "../../../shared/models.js";

const config = vi.hoisted(() => ({ value: { calendar: { timeZone: "UTC" }, engines: { claude: {}, opencode: { mode: "server" } } } as unknown as HundredfoldConfig }));
vi.mock("../../../shared/config.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../shared/config.js")>()), loadConfig: () => config.value }));
vi.mock("../../../engines/engine-version.js", () => ({ readEngineVersion: () => "2.1.348" }));
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
const told = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("../../operator-notification.js", () => ({
  notifyOperatorChannel: (message: string, onResult?: (sent: boolean) => void) => { told.messages.push(message); onResult?.(true); },
}));

/**
 * T116, the check before every turn (call C96), at the one place every engine call for a held session passes. Each case goes in
 * the way a turn does: through `timedEngine(...).run(...)`, with an engine that is only a stand-in.
 */

const made: string[] = [];
const MODEL = "claude-sonnet-4-5";
const GOOD = { limitUsd: 10, engines: ["claude"] as Array<"claude" | "opencode">, models: [MODEL], account: null };
let n = 0;

const member = (): string => memberIdentity(createUser(initDb(), { email: `turn-${Math.random()}@example.test`, displayName: "Mel", passwordHash: null, createdBy: "test" }).id);
const allowed = (extra: Partial<typeof GOOD> = {}): string => { const person = member(); allowMember(initDb(), person, { ...GOOD, ...extra }, "@operator", new Date(Date.now() - 60_000).toISOString()); return person; };
const chat = (person: string, toolset: "held-chat" | "calendar-run" = "held-chat", employee?: string): string => {
  const created = createSession({ engine: "claude", source: "web", sourceRef: `turn-${Math.random()}`, held: { person, toolset, tools: ["held_check"] }, ...(employee ? { employee } : {}) } as never);
  made.push(created.id);
  return created.id;
};
const opts = (sessionId: string): EngineRunOpts => ({ prompt: "hello", cwd: "/somewhere/else", sessionId, model: MODEL });
const answered: EngineResult = { sessionId: "e", result: "ok" };
const answers = () => ({ name: "claude", run: vi.fn().mockResolvedValue(answered) });

/** What a turn cost, as the turn ledger records it, for a session of the person's. */
function spend(person: string, cost: number | null, at = Date.now()): void {
  const db = initDb();
  const id = `turn-spend-${n += 1}`;
  db.prepare("INSERT INTO sessions (id, engine, source, source_ref, session_key, created_at, last_activity, status) VALUES (?, 'claude', 'web', ?, ?, ?, ?, 'idle')")
    .run(id, `web:${id}`, `web:${id}`, new Date(at).toISOString(), new Date(at).toISOString());
  db.prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'e', 'd', ?, ?)").run(id, person, new Date(at).toISOString());
  db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'claude', 'sonnet', 'web', ?, 1, ?, 10, 1)").run(id, id, at, cost);
}

beforeEach(() => { initDb().exec("DELETE FROM held_engine_checks"); writeGate("claude", "2.1.348", "passed"); told.messages.length = 0; });
afterEach(() => { for (const id of made.splice(0)) { deleteSession(id); removeHeldFolders(id); } });

describe("a turn on a family alias, which the CLI moves to newer models (the owners ticked concrete ones)", () => {
  const cliSays = (sonnet: string, haiku?: string) => setDiscoveredClaudeModelsForTest({ models: [], aliasTargets: { sonnet, ...(haiku ? { haiku } : {}) } });
  afterEach(() => setDiscoveredClaudeModelsForTest(null));

  /** The model the engine was handed for a turn on `model`, or why the turn did not run. */
  async function handed(ticked: string[], model: string): Promise<string | undefined> {
    const session = chat(allowed({ models: ticked }));
    const engine = answers();
    const result = await timedEngine(engine).run({ ...opts(session), model });
    return result.error ?? (engine.run.mock.calls[0]![0] as EngineRunOpts).model;
  }

  it("runs the ticked model, never the newer one the alias has moved to", async () => {
    cliSays("claude-sonnet-5-7");
    expect(await handed(["claude-sonnet-5-6"], "sonnet")).toBe("claude-sonnet-5-6");
    expect(await handed(["claude-sonnet-5-6"], "claude-sonnet-5-7")).toMatch(/not allowed/);
  });

  it("refuses the alias when only a model it no longer runs was ticked, by the CLI and the price table both", async () => {
    cliSays("claude-sonnet-5-6");
    expect(await handed(["claude-sonnet-5-5"], "sonnet")).toMatch(/not allowed/);
  });

  it("runs what the CLI says the alias is when that was ticked", async () => {
    cliSays("claude-sonnet-4-6");
    expect(await handed(["claude-sonnet-4-6"], "sonnet")).toBe("claude-sonnet-4-6");
  });

  it.each(["claude-haiku-4-5-20251001", "claude-haiku-4-5[1m]"])("reads what the CLI says when it writes it as %s", async (said) => {
    cliSays("claude-sonnet-5-6", said);
    expect(await handed(["claude-haiku-4-5"], "haiku")).toBe("claude-haiku-4-5");
    // The CLI's answer comes before the price table's, when both were ticked.
    expect(await handed(["claude-haiku-5-5", "claude-haiku-4-5"], "haiku")).toBe("claude-haiku-4-5");
  });

  it("leaves the model of a scheduler run with no agent as the operator set it", async () => {
    cliSays("claude-sonnet-5-7");
    const person = allowed({ models: ["claude-sonnet-5-6"] });
    const engine = answers();
    await timedEngine(engine).run({ ...opts(chat(person, "calendar-run")), model: "sonnet" });
    await timedEngine(engine).run({ ...opts(chat(person, "calendar-run", "some-employee")), model: "sonnet" });
    expect(engine.run.mock.calls.map((call) => (call[0] as EngineRunOpts).model)).toEqual(["sonnet", "claude-sonnet-5-6"]);
  });

  it("refuses an alias that stands for nothing ticked", async () => {
    cliSays("claude-sonnet-5-6");
    expect(await handed(["claude-opus-5-5"], "sonnet")).toMatch(/not allowed/);
  });

  it("leaves an alias that was itself ticked, and a ticked concrete id, as they are", async () => {
    cliSays("claude-sonnet-5-6");
    expect(await handed(["sonnet"], "sonnet")).toBe("sonnet");
    expect(await handed([MODEL], MODEL)).toBe(MODEL);
  });
});

describe("an opencode turn that produced something and reported no usage", () => {
  const FREE = "ollama/llama3";
  const opencodeChat = (person: string): string => {
    const created = createSession({ engine: "opencode", source: "web", sourceRef: `oc-${Math.random()}`, held: { person, toolset: "held-chat", tools: ["held_check"] } } as never);
    made.push(created.id);
    return created.id;
  };
  const silent: EngineResult = { sessionId: "e", result: "an answer", producedWithoutUsage: true };
  const engineOf = (result: EngineResult) => ({ name: "opencode", run: vi.fn().mockResolvedValue(result) });
  const runOn = (person: string, model: string, result: EngineResult) => {
    const session = opencodeChat(person);
    return timedEngine(engineOf(result)).run({ ...opts(session), model });
  };
  beforeEach(() => { writeGate("opencode", "2.1.348", "passed"); });

  it("holds the member's next turn when the model is priced above 0, as tokens with no cost do", async () => {
    const person = allowed({ engines: ["opencode"], models: [MODEL, FREE] });
    expect(await runOn(person, MODEL, silent)).toMatchObject({ result: "an answer" });
    expect(unknownTurnsOf(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(1);
    expect(await runOn(person, MODEL, answered)).toMatchObject({ error: expect.stringMatching(/not known/) });
  });

  // A real turn's result: one text event, then however the turn ended.
  const endedAs = (outcome: { code: number | null; terminationReason?: string; failure?: string }): EngineResult => {
    const turn = new OpencodeTurn("");
    turn.readLine(JSON.stringify({ sessionID: "ses_x", type: "text", part: { type: "text", text: "a half-written answer" } }), null);
    return turn.result({ code: outcome.code, terminationReason: outcome.terminationReason ?? null, stderr: "", ...(outcome.failure ? { failure: outcome.failure } : {}) });
  };

  it.each([
    ["a Stop", { code: null, terminationReason: "Interrupted by user" }],
    ["the gateway's timeout", { code: null, terminationReason: "opencode turn timed out" }],
    ["a stream that dropped", { code: 0, failure: "event stream closed" }],
  ])("does not hold when the turn ended partway through an answer: %s", async (_name, outcome) => {
    const person = allowed({ engines: ["opencode"], models: [MODEL] });
    const result = await runOn(person, MODEL, endedAs(outcome));
    expect(result.error).toBeDefined();
    expect(unknownTurnsOf(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(0);
    expect(await runOn(person, MODEL, answered)).toMatchObject({ result: "ok" });
  });

  it("does not hold when the turn failed after output", async () => {
    const person = allowed({ engines: ["opencode"], models: [MODEL] });
    await runOn(person, MODEL, { ...silent, result: "", error: "Upstream unavailable", producedWithoutUsage: undefined });
    expect(unknownTurnsOf(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(0);
  });

  it("still holds, from a real turn, when it ended normally with an answer and no usage", async () => {
    const person = allowed({ engines: ["opencode"], models: [MODEL] });
    const result = await runOn(person, MODEL, endedAs({ code: 0 }));
    expect(result).toMatchObject({ result: "a half-written answer" });
    expect(unknownTurnsOf(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(1);
  });

  it("does not hold when the model is free", async () => {
    const person = allowed({ engines: ["opencode"], models: [MODEL, FREE] });
    expect(await runOn(person, FREE, silent)).toMatchObject({ result: "an answer" });
    expect(unknownTurnsOf(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(0);
    expect(await runOn(person, FREE, answered)).toMatchObject({ result: "ok" });
  });

  it("does not hold for a failed turn that produced nothing, whatever the model", async () => {
    const person = allowed({ engines: ["opencode"], models: [MODEL] });
    await runOn(person, MODEL, { sessionId: "e", result: "", error: "Upstream unavailable" });
    expect(unknownTurnsOf(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(0);
    expect(await runOn(person, MODEL, answered)).toMatchObject({ result: "ok" });
  });

  it("is not judged for another engine's turn", async () => {
    const person = allowed({ engines: ["claude"], models: [MODEL] });
    const session = chat(person);
    await timedEngine({ name: "claude", run: vi.fn().mockResolvedValue(silent) }).run(opts(session));
    expect(unknownTurnsOf(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(0);
  });
});

describe("the check before every turn of a member's agent", () => {
  it("lets a turn start within the limit, on an engine and a model that were ticked", async () => {
    const person = allowed();
    spend(person, 9);
    const engine = answers();
    expect(await timedEngine(engine).run(opts(chat(person)))).toMatchObject({ result: "ok" });
    expect(engine.run).toHaveBeenCalledTimes(1);
  });

  it("starts nothing for a member whose agents were never allowed, and says so", async () => {
    const engine = answers();
    const result = await timedEngine(engine).run(opts(chat(member())));
    expect(result).toMatchObject({ result: "", error: expect.stringMatching(/not turned on/) });
    expect(engine.run).not.toHaveBeenCalled();
  });

  it("starts nothing once they were turned off, and keeps the limit", async () => {
    const person = allowed({ limitUsd: 7 });
    turnOffMember(initDb(), person, "@operator");
    const engine = answers();
    expect(await timedEngine(engine).run(opts(chat(person)))).toMatchObject({ error: expect.stringMatching(/not turned on/) });
    expect(engine.run).not.toHaveBeenCalled();
    allowMember(initDb(), person, { ...GOOD, limitUsd: 7 }, "@operator");
    expect(await timedEngine(engine).run(opts(chat(person)))).toMatchObject({ result: "ok" });
  });

  it("starts nothing at the limit, says so with the day it starts again, and tells the owners once however many turns it stops", async () => {
    const person = allowed({ limitUsd: 5 });
    spend(person, 5);
    const engine = answers();
    const session = chat(person);
    for (let i = 0; i < 3; i += 1) {
      const result = await timedEngine(engine).run(opts(session));
      expect(result).toMatchObject({ result: "", error: expect.stringMatching(/used this month's allowance.*until \w{3} 1 \w{3}\./) });
    }
    expect(engine.run).not.toHaveBeenCalled();
    expect(told.messages).toHaveLength(1);
    expect(told.messages[0]).toMatch(/reached the limit of \$5 for this month/);
  });

  it("starts nothing at a limit of 0, with nothing spent", async () => {
    const engine = answers();
    expect(await timedEngine(engine).run(opts(chat(allowed({ limitUsd: 0 }))))).toMatchObject({ error: expect.stringMatching(/not given your assistants anything to spend/) });
    expect(engine.run).not.toHaveBeenCalled();
  });

  it("starts nothing after a turn whose cost is not known, which is not free, and tells the owners once", async () => {
    const person = allowed({ limitUsd: 1000 });
    spend(person, null);
    const engine = answers();
    const session = chat(person);
    for (let i = 0; i < 2; i += 1) expect(await timedEngine(engine).run(opts(session))).toMatchObject({ error: expect.stringMatching(/not known/) });
    expect(engine.run).not.toHaveBeenCalled();
    expect(told.messages).toHaveLength(1);
    expect(told.messages[0]).toMatch(/no known cost this month/);
  });

  it("starts again once an owner saves the allowance after a turn whose cost is not known, which the member cannot do", async () => {
    const person = allowed({ limitUsd: 1000 });
    spend(person, null);
    const engine = answers();
    const session = chat(person);
    expect(await timedEngine(engine).run(opts(session))).toMatchObject({ error: expect.stringMatching(/not known/) });
    allowMember(initDb(), person, { ...GOOD, limitUsd: 1000 }, "@operator", new Date(Date.now() + 1).toISOString());
    expect(await timedEngine(engine).run(opts(session))).toMatchObject({ result: "ok" });
    expect(engine.run).toHaveBeenCalledOnce();
  });

  it("starts nothing on an engine or a model that was not ticked", async () => {
    const person = allowed();
    const engine = answers();
    const session = chat(person);
    expect(await timedEngine(engine).run({ ...opts(session), model: "claude-opus-4-1" })).toMatchObject({ error: expect.stringMatching(/model/) });
    expect(engine.run).not.toHaveBeenCalled();
  });

  it("is not held by the receipt-only row a turn leaves when another record had already counted its requests", async () => {
    const person = allowed({ limitUsd: 1000 });
    initDb().prepare("DELETE FROM turn_usage").run();
    const session = chat(person);
    initDb().prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'e', 'd', ?, ?)").run(session, person, new Date().toISOString());
    const counted = { cost: 0.5, numTurns: 1, costMark: { conversation: "c1", mark: { from: 1, counted: {} }, after: 0 }, usage: [{ model: "sonnet", inputTokens: 10, outputTokens: 10, cost: 0.5 }] };
    // Counted by one record (between turns, or before a cut-off), then settled by the turn's own receipt, which finds it counted.
    recordTurnAccounting(session, counted as never);
    recordTurnAccounting(session, counted as never, { receipt: true });
    const rows = initDb().prepare("SELECT turns, cost FROM turn_usage WHERE session_id = ? ORDER BY rowid").all(session);
    expect(rows).toEqual([{ turns: 0, cost: 0.5 }, { turns: 1, cost: null }]);
    expect(chatTurnsWithoutCost(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(0);
    expect(spendOfPerson(initDb(), person, "2000-01-01T00:00:00.000Z").costUsd).toBe(0.5);
    expect(await timedEngine(answers()).run(opts(session))).toMatchObject({ result: "ok" });
    // A turn that reached a model, and has no figure and no earlier record, is the one that is unknown.
    recordTurnAccounting(session, { numTurns: 1, usage: [{ model: "a-model-without-a-price", inputTokens: 5, outputTokens: 5 }] }, { receipt: true });
    expect(chatTurnsWithoutCost(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(1);
  });

  it("is held by a turn the engine itself could not cost (its transcript unreadable), which leaves no tokens, and not by a refusal or an error", async () => {
    const person = allowed({ limitUsd: 1000 });
    initDb().prepare("DELETE FROM turn_usage").run();
    initDb().prepare("DELETE FROM member_unknown_turns").run();
    const session = chat(person);
    initDb().prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'e', 'd', ?, ?)").run(session, person, new Date().toISOString());
    const settle = (result: EngineResult) => recordTurnAccounting(session, accountingOf(result, MODEL), { receipt: true });
    // The claude engine, which could not read what the turn cost: it drops the cost and the tokens and says the turn is unpriced.
    const unreadable = { name: "claude", run: vi.fn().mockImplementation(async () => {
      const result: EngineResult = { sessionId: "e", result: "an answer", numTurns: 1 };
      applyTurnCost(result, "unreadable", MODEL, { turnFrom: Date.now(), conversation: "c1" });
      return result;
    }) };
    const first = await timedEngine(unreadable).run(opts(session));
    expect(first).toMatchObject({ result: "an answer", unpricedTurns: 1 });
    settle(first);
    expect(initDb().prepare("SELECT turns, cost, input_tokens AS tokens FROM turn_usage WHERE session_id = ?").all(session)).toEqual([{ turns: 1, cost: null, tokens: null }]);
    expect(await timedEngine(answers()).run(opts(session))).toMatchObject({ error: expect.stringMatching(/not known/) });
    // An owner saving the allowance clears it, and the next turn runs.
    allowMember(initDb(), person, { ...GOOD, limitUsd: 1000 }, "@operator", new Date(Date.now() + 1).toISOString());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await timedEngine(answers()).run(opts(session))).toMatchObject({ result: "ok" });
  });

  it("judges the model a turn really runs on: the turn's, else the session's, else the engine's configured one, and none is refused", async () => {
    const person = allowed();
    const engine = answers();
    const bare = (session: string) => ({ ...opts(session), model: undefined });
    // Nothing names a model: the engine would use its own default, which no owner ticked.
    const none = chat(person);
    expect(await timedEngine(engine).run(bare(none))).toMatchObject({ result: "", error: expect.stringMatching(/has no model set.*Pick one of the models your owners have allowed, in this assistant's settings/) });
    expect(engine.run).not.toHaveBeenCalled();
    // The owners are told once, and why.
    expect(told.messages).toHaveLength(1);
    expect(told.messages[0]).toMatch(/assistant has no model set.*pick one of the models you have allowed/);
    await timedEngine(engine).run(bare(none));
    expect(told.messages).toHaveLength(1);
    // The engine is configured with one the owners ticked, or with one they did not.
    const engines = config.value.engines as unknown as Record<string, { model?: string }>;
    engines.claude = { model: MODEL };
    expect(await timedEngine(engine).run(bare(none))).toMatchObject({ result: "ok" });
    engines.claude = { model: "claude-opus-4-1" };
    expect(await timedEngine(engine).run(bare(none))).toMatchObject({ error: expect.stringMatching(/model your owners have not allowed/) });
    // The session's own model comes before the engine's.
    initDb().prepare("UPDATE sessions SET model = ? WHERE id = ?").run(MODEL, none);
    expect(await timedEngine(engine).run(bare(none))).toMatchObject({ result: "ok" });
    engines.claude = {};
    expect(engine.run).toHaveBeenCalledTimes(2);
  });

  it("is not held for the rest of the month by a turn it refused, or by one that failed before it spent anything, as the turn runner records them", async () => {
    const person = allowed({ limitUsd: 1000 });
    initDb().prepare("DELETE FROM turn_usage").run();
    const session = chat(person);
    initDb().prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'e', 'd', ?, ?)").run(session, person, new Date().toISOString());
    // What `settleTurn` does with every result it settles: the accounting of the result, written as the turn's receipt.
    const settle = (result: EngineResult, model: string) => recordTurnAccounting(session, accountingOf(result, model), { receipt: true });
    const engine = answers();
    const refusedOnce = await timedEngine(engine).run({ ...opts(session), model: "claude-opus-4-1" });
    expect(refusedOnce.error).toMatch(/model/);
    settle(refusedOnce, "claude-opus-4-1");
    const broke = await timedEngine({ name: "claude", run: vi.fn().mockResolvedValue({ sessionId: "", result: "", error: "boom" }) }).run(opts(session));
    settle(broke, MODEL);
    const ledger = initDb().prepare("SELECT turns, cost, input_tokens AS tokens FROM turn_usage WHERE session_id = ?").all(session);
    expect(ledger).toEqual([{ turns: 1, cost: null, tokens: null }, { turns: 1, cost: null, tokens: null }]);
    expect(chatTurnsWithoutCost(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(0);
    // The next turn, on a model that was ticked, runs.
    expect(await timedEngine(engine).run(opts(session))).toMatchObject({ result: "ok" });
    // A turn that did reach a model, and reported tokens with no figure for them, is the unknown cost that holds.
    settle({ sessionId: "e", result: "ok", usage: [{ model: "a-model-without-a-price", inputTokens: 40, outputTokens: 8 }] }, "a-model-without-a-price");
    expect(chatTurnsWithoutCost(initDb(), person, "2000-01-01T00:00:00.000Z")).toBe(1);
    expect(await timedEngine(engine).run(opts(session))).toMatchObject({ error: expect.stringMatching(/not known/) });
  });

  it("is asked again for a turn tried again after a usage limit: each call of the engine is a turn", async () => {
    const person = allowed({ limitUsd: 5 });
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    const session = chat(person);
    await timedEngine(engine).run(opts(session));
    spend(person, 5);
    expect(await timedEngine(engine).run(opts(session))).toMatchObject({ error: expect.stringMatching(/allowance/) });
    expect(engine.run).toHaveBeenCalledTimes(1);
  });

  it("lets a turn that is running finish when the limit is reached under it", async () => {
    const person = allowed({ limitUsd: 5 });
    const engine = { name: "claude", run: vi.fn().mockImplementation(async () => { spend(person, 500); return answered; }) };
    expect(await timedEngine(engine).run(opts(chat(person)))).toMatchObject({ result: "ok" });
    expect(await timedEngine(engine).run(opts(chat(person)))).toMatchObject({ result: "", error: expect.stringMatching(/allowance/) });
  });

  it("is the same for Todo work as for a chat: a session of the same hold", async () => {
    const person = allowed({ limitUsd: 1 });
    spend(person, 1);
    const todoWork = chat(person);
    initDb().prepare("UPDATE sessions SET source = 'delegation' WHERE id = ?").run(todoWork);
    const engine = answers();
    expect(await timedEngine(engine).run(opts(todoWork))).toMatchObject({ error: expect.stringMatching(/allowance/) });
    expect(engine.run).not.toHaveBeenCalled();
  });

  it("does not ask for a scheduler run's turn of a member who was never allowed: it goes as it does today", async () => {
    const engine = answers();
    expect(await timedEngine(engine).run(opts(chat(member(), "calendar-run")))).toMatchObject({ result: "ok" });
  });

  it("stops a scheduler run's own turn at the limit of one who was allowed, and at 0 once turned off", async () => {
    const person = allowed({ limitUsd: 2 });
    const run = chat(person, "calendar-run");
    const engine = answers();
    expect(await timedEngine(engine).run(opts(run))).toMatchObject({ result: "ok" });
    spend(person, 2);
    expect(await timedEngine(engine).run(opts(run))).toMatchObject({ error: expect.stringMatching(/allowance/) });
  });

  it("asks a scheduler run's turn that runs as one of their employees as a chat is asked, and a run with none as before", async () => {
    const person = allowed();
    const asEmployee = chat(person, "calendar-run", "some-employee");
    const plain = chat(person, "calendar-run");
    const engine = answers();
    const unticked = { ...opts(asEmployee), model: "claude-haiku-4-5" };
    // The model the owners did not tick: refused for the employee's run, let through for a run with no employee.
    expect(await timedEngine(engine).run(unticked)).toMatchObject({ result: "", error: expect.stringMatching(/model your owners have not allowed/) });
    expect(engine.run).not.toHaveBeenCalled();
    expect(await timedEngine(engine).run({ ...unticked, sessionId: plain })).toMatchObject({ result: "ok" });
    expect(await timedEngine(engine).run(opts(asEmployee))).toMatchObject({ result: "ok" });
    // Turned off: the employee's run stops at its next turn, a run with none goes on within its limit.
    turnOffMember(initDb(), person, "@operator");
    expect(await timedEngine(engine).run(opts(asEmployee))).toMatchObject({ error: expect.stringMatching(/not turned on/) });
    expect(await timedEngine(engine).run(opts(plain))).toMatchObject({ result: "ok" });
  });
});
