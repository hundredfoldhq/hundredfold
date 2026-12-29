import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { START, HOUR, answer, fallbackConfig, fallbackExpiryHarness, limitedUntil } from "./helpers/fallback-expiry-harness.js";
import { scriptedEngine } from "./helpers/turn-parity-harness.js";
import type { EngineResult, EngineRunOpts } from "../../shared/types.js";

/**
 * The login every turn of the usage ledger ran on: worked out where the gateway calls the engine, from the run's own
 * options, and never read from the session when the turn is recorded. Covers each kind of login, a turn cut off on
 * one and finished on another, spend between turns after a session has moved, and a ledger made before the column.
 */

const { registry, reset, settled, override } = await fallbackExpiryHarness("hundredfold-usage-account-");
const { SessionManager } = await import("../manager.js");
const { initDb } = await import("../../shared/db.js");
const { runAccountOf, accountOfRow } = await import("../run-account.js");
const { runTimed } = await import("../run-timed.js");
const { accountingOf, recordCutOffSpend } = await import("../turn/accounting.js");
const { claudeProfileFromDir } = await import("../../shared/claude-profile.js");
const { remoteClaudeAccountKey, registerRemoteAccountDefaults } = await import("../../shared/engine-account.js");
const { migrateUsageLedger } = await import("../usage-ledger.js");
const { ensureUsageAnalyticsIndexes } = await import("../usage-analytics-store.js");
const { claudeSpendLedger } = await import("../../gateway/claude-spend-ledger.js");
const { connectorMessage, connectorStub, eventually } = await import("./helpers/turn-parity-harness.js");

let db: ReturnType<typeof initDb>;
beforeAll(() => { db = initDb(); });
afterEach(() => { vi.useRealTimers(); registerRemoteAccountDefaults(() => undefined); });

interface Row { engine: string; account: string | null; model: string | null; turns: number; input_tokens: number | null }
const rows = (id: string) => db.prepare("SELECT engine, account, model, turns, input_tokens FROM turn_usage WHERE session_id = ? ORDER BY id").all(id) as Row[];
const session = (engine: string, extra: Record<string, unknown> = {}) =>
  registry.createSession({ engine, model: "opus", source: "web", sourceRef: `web:${Math.random()}`, employee: "worker", ...extra }).id;
const usage = (model: string | undefined, inputTokens: number) => [{ ...(model ? { model } : {}), inputTokens, outputTokens: 1 }];

/** The way a turn is recorded: the engine is called through `runTimed` with these options, and its result is accounted. */
async function recorded(id: string, engineName: string, opts: Partial<EngineRunOpts>, result: Partial<EngineResult>, model?: string): Promise<void> {
  const run = await runTimed({ name: engineName, run: async () => ({ sessionId: "", result: "", ...result }) }, { prompt: "p", cwd: "/tmp", ...(model ? { model } : {}), ...opts });
  registry.recordTurnAccounting(id, accountingOf(run, model), { receipt: true });
}

describe("the login a run is on", () => {
  const work = claudeProfileFromDir(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-usage-work-")));

  it.each([
    ["Claude on the gateway's own login", "claude", {}, "claude"],
    ["Claude on a named local profile", "claude", { claudeProfile: work }, `claude:${work.key}`],
    ["Claude on another machine, no profile", "claude", { remoteHost: "box", remoteUser: "dev" }, "claude@dev@box"],
    ["Claude on another machine with no user", "claude", { remoteHost: "box" }, "claude@box"],
    ["Codex on the gateway", "codex", {}, "codex"],
    ["Codex on another machine", "codex", { remoteHost: "box", remoteUser: "dev" }, "codex@dev@box"],
    ["an engine with one login", "grok", {}, "grok"],
  ] as const)("is the key Limits lists for %s", (_name, engine, opts, key) => {
    expect(runAccountOf(engine, opts)).toEqual({ engine, account: key });
    expect(accountOfRow(runAccountOf(engine, opts), engine, "any-model")).toBe(key);
  });

  it("keys a remote profile by the directory on its host, as Limits does", () => {
    const login = runAccountOf("claude", { remoteHost: "box", remoteUser: "dev", remoteClaudeConfigDir: "/home/dev/.claude-work" });
    expect(login.account).toBe(remoteClaudeAccountKey({ remoteHost: "box", remoteUser: "dev" }, "/home/dev/.claude-work"));
    expect(login.account).toMatch(/^claude@dev@box:./);
    // A remote employee that inherits the instance-wide profile directory is keyed on it too.
    registerRemoteAccountDefaults(() => ({ claudeConfigDir: "/srv/profiles/shared" }) as never);
    expect(runAccountOf("claude", { remoteHost: "box", remoteUser: "dev" }).account).toBe(remoteClaudeAccountKey({ remoteHost: "box", remoteUser: "dev" }, "/srv/profiles/shared"));
  });

  it("is, for opencode, the provider of each row's own model id", () => {
    const local = runAccountOf("opencode", {});
    expect(local).toEqual({ engine: "opencode" });
    expect(accountOfRow(local, "opencode", "opencode-go/deepseek-v4.1-flash")).toBe("opencode/opencode-go");
    expect(accountOfRow(local, "opencode", "openrouter/meta-llama/llama-4")).toBe("opencode/openrouter");
    // No provider in the model id: not known, and never guessed.
    for (const model of ["kimi", "", undefined, null, "/kimi", "zen/"]) expect(accountOfRow(local, "opencode", model), String(model)).toBeNull();
    const remote = runAccountOf("opencode", { remoteHost: "box", remoteUser: "dev" });
    expect(accountOfRow(remote, "opencode", "zen/kimi")).toBe("opencode/zen@dev@box");
  });

  it("is not the account of a row on another engine, or of no run", () => {
    expect(accountOfRow(runAccountOf("claude", {}), "codex", "gpt-5")).toBeNull();
    expect(accountOfRow(undefined, "claude", "opus")).toBeNull();
  });

  it("is put on the result by runTimed, from the options the engine was called with", async () => {
    const result = await runTimed({ name: "codex", run: async () => ({ sessionId: "", result: "" }) }, { prompt: "p", cwd: "/tmp", remoteHost: "box", remoteUser: "dev" });
    expect(result.login).toEqual({ engine: "codex", account: "codex@dev@box" });
    expect(result.runMs).toBeGreaterThanOrEqual(0);
    // An engine that names none leaves the account unknown rather than guessed.
    expect((await runTimed({ run: async () => ({ sessionId: "", result: "" }) }, { prompt: "p", cwd: "/tmp" })).login).toBeUndefined();
    expect(accountingOf(result, "gpt-5").login).toEqual({ engine: "codex", account: "codex@dev@box" });
  });
});

describe("what the ledger records of each login", () => {
  beforeEach(() => { db.exec("DELETE FROM turn_usage; DELETE FROM engine_spend; DELETE FROM session_cost_marks; DELETE FROM sessions;"); });
  const work = claudeProfileFromDir(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-usage-profile-")));

  it.each([
    ["the gateway's own Claude login", "claude", {}, "claude"],
    ["a named local Claude profile", "claude", { claudeProfile: work }, `claude:${work.key}`],
    ["a Claude login on another machine", "claude", { remoteHost: "box", remoteUser: "dev" }, "claude@dev@box"],
    ["a remote Claude login with no user", "claude", { remoteHost: "box" }, "claude@box"],
    ["Codex on the gateway", "codex", {}, "codex"],
    ["Codex on another machine", "codex", { remoteHost: "box", remoteUser: "dev" }, "codex@dev@box"],
  ] as const)("puts a turn on %s on its key", async (_name, engine, opts, key) => {
    const id = session(engine);
    await recorded(id, engine, opts, { cost: 0.1, usage: usage(undefined, 10) });
    expect(rows(id)).toMatchObject([{ engine, account: key, turns: 1, input_tokens: 10 }]);
  });

  it("puts an opencode turn on the provider of its model, and none when the model names none", async () => {
    const id = session("opencode", { model: null });
    await recorded(id, "opencode", {}, { cost: 0.1, usage: usage("opencode-go/deepseek-v4.1-flash", 10) }, "opencode-go/deepseek-v4.1-flash");
    await recorded(id, "opencode", {}, { cost: 0.1, usage: usage("kimi", 20) }, "kimi");
    await recorded(id, "opencode", { remoteHost: "box", remoteUser: "dev" }, { cost: 0.1, usage: usage("zen/kimi", 30) }, "zen/kimi");
    // A turn that reports no tokens still has the model the run was given.
    await recorded(id, "opencode", {}, { cost: 0.1 }, "anthropic/sonnet");
    expect(rows(id)).toMatchObject([
      { account: "opencode/opencode-go", input_tokens: 10 },
      { account: null, input_tokens: 20 },
      { account: "opencode/zen@dev@box", input_tokens: 30 },
      { account: "opencode/anthropic", input_tokens: null },
    ]);
  });

  it("takes each of a turn's rows from its own model when a turn answers on several", async () => {
    const id = session("opencode");
    await recorded(id, "opencode", {}, { cost: 0.3, usage: [{ model: "anthropic/sonnet", inputTokens: 5, outputTokens: 1, cost: 0.1 }, { model: "zen/kimi", inputTokens: 6, outputTokens: 1, cost: 0.2 }] });
    expect(rows(id).map((row) => row.account)).toEqual(["opencode/anthropic", "opencode/zen"]);
  });

  it("leaves the account unknown when the run did not say which, and when it ran on another engine than the row", async () => {
    const id = session("claude");
    registry.recordTurnAccounting(id, { cost: 0.1, usage: usage("opus", 1) });
    registry.recordTurnAccounting(id, { cost: 0.1, usage: usage("gpt-5", 2), engine: "codex", login: { engine: "claude", account: "claude" } });
    expect(rows(id).map((row) => row.account)).toEqual([null, null]);
  });

  it("keeps a run's login when the session's override has already moved to another account by the time it is recorded", async () => {
    const id = session("claude");
    const first = await runTimed({ name: "claude", run: async () => ({ sessionId: "", result: "", cost: 0.5, usage: usage("claude-opus-5-5", 900) }) }, { prompt: "p", cwd: "/tmp" });
    // A usage limit moved the session onto a named login before the cut-off was recorded.
    registry.updateSession(id, { transportMeta: { engineOverride: { originalAccount: "claude", substituteAccount: `claude:${work.key}`, substituteConfigDir: work.dir } } });
    recordCutOffSpend(id, first, { engine: "claude", model: "claude-opus-5-5" });
    expect(rows(id)).toMatchObject([{ engine: "claude", account: "claude", turns: 0, input_tokens: 900 }]);
    const second = await runTimed({ name: "claude", run: async () => ({ sessionId: "", result: "", cost: 0.2, usage: usage("claude-opus-5-5", 70) }) }, { prompt: "p", cwd: "/tmp", claudeProfile: work });
    registry.recordTurnAccounting(id, accountingOf(second, "claude-opus-5-5"), { receipt: true });
    expect(rows(id)).toMatchObject([{ account: "claude", turns: 0, input_tokens: 900 }, { account: `claude:${work.key}`, turns: 1, input_tokens: 70 }]);
  });

  it("puts what a Claude session spent between turns on the login its process started on, after the session has moved", async () => {
    const id = session("claude");
    registry.updateSession(id, { transportMeta: { engineOverride: { originalAccount: "claude", substituteAccount: "claude:other", substituteConfigDir: "/profiles/other" } } });
    const ledger = claudeSpendLedger(() => {});
    expect(ledger.record(id, { cost: 0.4, numTurns: 2, model: "claude-opus-5-5", usage: usage("claude-opus-5-5", 300), account: `claude:${work.key}` })).toBe(true);
    expect(ledger.record(id, { cost: 0.1, numTurns: 1, usage: usage("claude-opus-5-5", 20) })).toBe(true);
    expect(rows(id)).toMatchObject([
      { engine: "claude", account: `claude:${work.key}`, turns: 0, input_tokens: 300 },
      { engine: "claude", account: null, turns: 0, input_tokens: 20 },
    ]);
  });
});

describe("a turn a usage limit cut off on one login and another finished", () => {
  const profileDir = (name: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hundredfold-usage-${name}-`));
    fs.writeFileSync(path.join(dir, ".credentials.json"), "{\"signedIn\":true}");
    return dir;
  };
  const SPARE = profileDir("spare");
  const spareKey = `claude:${claudeProfileFromDir(SPARE).key}`;
  const OPUS = "claude-opus-5-5";

  const limited = (tokens: number): EngineResult => ({ ...limitedUntil(new Date(START.getTime() + 3 * HOUR)), cost: 0.5, numTurns: 2, usage: [{ model: OPUS, inputTokens: tokens, outputTokens: 4, cost: 0.5 }] });
  const done = (text: string, thread: string, tokens: number): EngineResult => ({ ...answer(text, thread), cost: 0.25, numTurns: 1, usage: [{ model: OPUS, inputTokens: tokens, outputTokens: 2, cost: 0.25 }] });

  function build(script: EngineResult[]) {
    const cfg = fallbackConfig() as any;
    cfg.engines.claude = { bin: process.execPath, model: "opus", accounts: { spare: { configDir: SPARE } }, fallback: [{ engine: "claude", profile: "spare" }, "codex"] };
    cfg.models.claude = { default: "opus", models: [{ id: "opus" }] };
    const claude: any = scriptedEngine("claude", script);
    const profiles: Array<string | null> = [];
    const run = claude.run;
    claude.run = async (opts: any) => {
      profiles.push(opts.claudeProfile?.dir ?? null);
      return run(opts);
    };
    const manager = new SessionManager(cfg, new Map([["claude", claude], ["codex", scriptedEngine("codex", [answer("codex answer", "codex-thread")])]]) as never, "usage-account-boot");
    return { manager, profiles };
  }

  async function turn(manager: InstanceType<typeof SessionManager>, key: string, text: string): Promise<string> {
    const answers = (id: string) => registry.getMessages(id).filter((m) => m.role === "assistant").length;
    const existing = registry.getSessionBySessionKey(key);
    const before = existing ? answers(existing.id) : 0;
    const routed = await manager.route(connectorMessage(key, text), connectorStub(), { employee: { name: "a-worker", engine: "claude", model: "opus", persona: "Usage account fixture" } as never });
    const id = routed!.sessionId;
    await eventually(() => answers(id) > before && settled(id));
    return id;
  }

  beforeEach(() => {
    reset();
    db.exec("DELETE FROM turn_usage");
  });

  it("puts each login's tokens on its own, and the turn on the one that finished it", async () => {
    const { manager, profiles } = build([limited(900), done("on spare", "spare-thread", 70), done("still on spare", "spare-thread-2", 71), done("back home", "home-thread", 72)]);
    const id = await turn(manager, "stub:cut-off", "one");
    expect(override(id)).toMatchObject({ substituteAccount: spareKey });
    expect(profiles).toEqual([null, SPARE]);
    expect(rows(id)).toEqual([
      { engine: "claude", account: "claude", model: OPUS, turns: 0, input_tokens: 900 },
      { engine: "claude", account: spareKey, model: OPUS, turns: 1, input_tokens: 70 },
    ]);
    // Inside the window the session stays on the other login, so its next turn is the other login's.
    await turn(manager, "stub:cut-off", "two");
    expect(rows(id).at(-1)).toMatchObject({ account: spareKey, turns: 1, input_tokens: 71 });
    // The reset hands it back, and the turn after is on its own login again.
    vi.setSystemTime(new Date(START.getTime() + 4 * HOUR));
    await turn(manager, "stub:cut-off", "three");
    expect(override(id)).toBeUndefined();
    expect(rows(id).at(-1)).toMatchObject({ account: "claude", turns: 1, input_tokens: 72 });
    // One turn each, three in all, however the logins were swapped.
    expect(rows(id).reduce((n, row) => n + row.turns, 0)).toBe(3);
  }, 90_000);
});

describe("a ledger made before it kept the account", () => {
  it("gets the column, keeps every row it has with no account, and takes new rows with one", () => {
    db.exec("DROP INDEX IF EXISTS idx_turn_usage_engine_account_model_at; ALTER TABLE turn_usage DROP COLUMN account");
    const insert = db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, input_tokens) VALUES (?, 'gone', 'claude', 'opus', 'web', ?, 1, 5)");
    insert.run("old-1", 1_000);
    expect((db.prepare("PRAGMA table_info(turn_usage)").all() as Array<{ name: string }>).some((c) => c.name === "account")).toBe(false);

    migrateUsageLedger(db);
    ensureUsageAnalyticsIndexes(db);
    expect((db.prepare("PRAGMA table_info(turn_usage)").all() as Array<{ name: string }>).filter((c) => c.name === "account")).toHaveLength(1);
    expect(db.prepare("SELECT turn_id, account FROM turn_usage WHERE turn_id = 'old-1'").get()).toEqual({ turn_id: "old-1", account: null });
    db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, source, at_ms, turns, account) VALUES ('new-1', 'gone', 'claude', 'web', 2000, 1, 'claude:work')").run();
    expect(db.prepare("SELECT account FROM turn_usage WHERE turn_id = 'new-1'").get()).toEqual({ account: "claude:work" });
    // Running it again changes nothing.
    migrateUsageLedger(db);
    expect(db.prepare("SELECT COUNT(*) AS n FROM turn_usage WHERE turn_id IN ('old-1', 'new-1')").get()).toEqual({ n: 2 });
    db.exec("DELETE FROM turn_usage");
  });

  it("copies engine_spend with no account, and replaces the ledger's old index with the one led by the account", () => {
    db.exec("DROP TABLE turn_usage; DELETE FROM engine_spend; DELETE FROM sessions");
    db.prepare("INSERT INTO engine_spend (session_id, engine, model, cost, at_ms) VALUES ('gone', 'claude', 'opus', 0.5, 1000)").run();
    db.exec("CREATE INDEX idx_turn_usage_engine_model_at ON turn_usage (engine, model, at_ms)".replace("ON turn_usage", "ON engine_spend").replace("idx_turn_usage_engine_model_at", "idx_scratch_unrelated"));
    migrateUsageLedger(db);
    expect(db.prepare("SELECT engine, account, turns, cost FROM turn_usage").all()).toEqual([{ engine: "claude", account: null, turns: 1, cost: 0.5 }]);
    db.exec("CREATE INDEX idx_turn_usage_engine_model_at ON turn_usage (engine, model, at_ms)");
    ensureUsageAnalyticsIndexes(db);
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'turn_usage'").all() as Array<{ name: string }>).map((row) => row.name);
    expect(names).toContain("idx_turn_usage_engine_account_model_at");
    expect(names).not.toContain("idx_turn_usage_engine_model_at");
    db.exec("DROP INDEX idx_scratch_unrelated; DELETE FROM turn_usage; DELETE FROM engine_spend");
  });
});
