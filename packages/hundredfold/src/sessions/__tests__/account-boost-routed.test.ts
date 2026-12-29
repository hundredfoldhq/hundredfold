import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectorMessage, connectorStub, createTestHome, engineResult, eventually, scriptedEngine, testConfig } from "./helpers/turn-parity-harness.js";
import type { HundredfoldConfig } from "../../shared/types.js";

/**
 * A session a connector routes, and a cron job's (both go through `SessionManager.route`), starts on the boosted account like
 * every other start while a boost is on: an agent of another engine moves to Claude, an engine or model the caller named
 * stays, and the session after a boost ended is routed as before.
 */

const HOME = createTestHome("hundredfold-account-boost-routed-");
const BOOST_FILE = path.join(HOME, "state", "account-boost.json");
const dbModule = await import("../../shared/db.js");

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));

const SPARE = path.join(process.env.HUNDREDFOLD_VITEST_SYSTEM_TEMP_ROOT ?? os.tmpdir(), "account-boost-routed-spare");
const HOUR = 3_600_000;

let registry: typeof import("../registry.js");
let ManagerClass: typeof import("../manager.js").SessionManager;
let spareKey: string;

beforeAll(async () => {
  registry = await import("../registry.js");
  ({ SessionManager: ManagerClass } = await import("../manager.js"));
  const { claudeProfileFromDir } = await import("../../shared/claude-profile.js");
  spareKey = `claude:${claudeProfileFromDir(SPARE).key}`;
  fs.mkdirSync(SPARE, { recursive: true });
  dbModule.initDb();
}, 60_000);
afterAll(() => fs.rmSync(SPARE, { recursive: true, force: true }));

beforeEach(() => {
  dbModule.initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
  fs.rmSync(BOOST_FILE, { force: true });
});

function boost(over: Record<string, unknown> = {}): void {
  fs.mkdirSync(path.dirname(BOOST_FILE), { recursive: true });
  fs.writeFileSync(BOOST_FILE, JSON.stringify({
    account: spareKey, startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + 3 * HOUR).toISOString(), endsAtSource: "custom", ...over,
  }));
}

function config(): HundredfoldConfig {
  const base = testConfig() as unknown as Record<string, unknown>;
  const engines = base["engines"] as Record<string, unknown>;
  engines["claude"] = { bin: process.execPath, model: "opus", accounts: { spare: { configDir: SPARE } } };
  engines["codex"] = { bin: process.execPath, model: "gpt-5.6-sol", fallbackModelMap: { "gpt-5.6-sol": "sonnet" } };
  base["models"] = {
    claude: { default: "opus", models: [{ id: "opus" }, { id: "sonnet" }] },
    codex: { default: "gpt-5.6-sol", models: [{ id: "gpt-5.6-sol" }] },
  };
  return base as unknown as HundredfoldConfig;
}

const onCodex = { name: "codex-worker", engine: "codex", model: "gpt-5.6-sol", persona: "Routed start fixture" };

async function route(opts: Record<string, unknown> = {}, source = "slack") {
  const manager = new ManagerClass(config(), new Map<string, unknown>([
    ["claude", scriptedEngine("claude", [engineResult({ result: "ok" })])],
    ["codex", scriptedEngine("codex", [engineResult({ result: "ok" })])],
  ]) as never, "boost-boot");
  const key = `stub:boost-${Math.random().toString(16).slice(2)}`;
  const routed = await manager.route({ ...connectorMessage(key, "probe"), source } as never, connectorStub(), opts);
  const id = routed!.sessionId;
  await eventually(() => ["idle", "error", "interrupted"].includes(registry.getSession(id)?.status ?? ""));
  return registry.getSession(id)!;
}

const pickOf = (session: { transportMeta: unknown }) => (session.transportMeta as { accountPick?: { picked: string; reason: string } } | null)?.accountPick;

describe.each([["a connector", "slack"], ["a cron job", "cron"]])("%s", (_name, source) => {
  it("starts an agent of another engine on the boosted account, on Claude", async () => {
    boost();
    const session = await route({ employee: onCodex }, source);
    expect(session).toMatchObject({ engine: "claude", model: "sonnet", claudeConfigDir: SPARE });
    expect(pickOf(session)).toMatchObject({ picked: spareKey, reason: "boost" });
  }, 30_000);

  it("keeps an engine or a model the caller named", async () => {
    boost();
    const engine = await route({ employee: onCodex, engine: "codex" }, source);
    expect(engine).toMatchObject({ engine: "codex", claudeConfigDir: null });
    const model = await route({ employee: onCodex, model: "gpt-5.6-sol" }, source);
    expect(model).toMatchObject({ engine: "codex", claudeConfigDir: null });
    expect([pickOf(engine), pickOf(model)]).toEqual([undefined, undefined]);
  }, 60_000);

  it("routes as before when no boost is on or it has ended", async () => {
    const none = await route({ employee: onCodex }, source);
    boost({ startedAt: new Date(Date.now() - 2 * HOUR).toISOString(), endsAt: new Date(Date.now() - HOUR).toISOString() });
    const ended = await route({ employee: onCodex }, source);
    expect([none.engine, ended.engine]).toEqual(["codex", "codex"]);
    expect([pickOf(none), pickOf(ended), none.claudeConfigDir, ended.claudeConfigDir]).toEqual([undefined, undefined, null, null]);
  }, 60_000);
});
