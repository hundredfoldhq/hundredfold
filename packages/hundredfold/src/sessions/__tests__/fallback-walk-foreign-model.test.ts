import { describe, expect, it, vi } from "vitest";
import { logger } from "../../shared/logger.js";
import type { Employee, HundredfoldConfig } from "../../shared/types.js";
import { answer, catalogue, config, employee, handleRateLimit, limited, limitedTurn, newSession, overrideOf, reg, scripted, useWalkHarness, who } from "./fallback-walk-harness.js";

/** A hop onto a Claude account hands Claude only a model it serves, whichever engine the turn left and whatever the map was written for. */

useWalkHarness();

const SOL = "gpt-5.6-sol";
const TO_B = { engine: "claude", profile: "B" };
const TO_CODEX = { engine: "codex" };

/** The models each engine lists: a walk suite lists none unless it says so. */
function listModels(): void {
  const entry = (...ids: string[]) => ({ available: true, defaultModel: ids[0], models: ids.map((id) => ({ id })) });
  catalogue.value = { claude: entry("opus", "sonnet", "haiku"), codex: entry("gpt", SOL) };
}

type MappedEngine = "claude" | "codex";

/** The harness's config with a `fallbackModelMap` on one engine. */
function withMap(engine: MappedEngine, fallbackModelMap: Record<string, string>): HundredfoldConfig {
  return { ...config, engines: { ...config.engines, [engine]: { ...config.engines[engine], fallbackModelMap } } } as HundredfoldConfig;
}

/** The harness's config with a map on account A, which the suite's Claude sessions run as. */
function withAccountMap(fallbackModelMap: Record<string, string>): HundredfoldConfig {
  const claude = config.engines.claude;
  const accounts = { ...claude.accounts, A: { ...claude.accounts!.A, fallbackModelMap } };
  return { ...config, engines: { ...config.engines, claude: { ...claude, accounts } } } as HundredfoldConfig;
}

function codexWorker(fallback: Employee["fallback"]): Employee {
  return { name: "codex-worker", engine: "codex", fallback } as Employee;
}

/** Runs one limited turn; the stand-ins answer once `limitedHops` of them were limited too. */
async function hop(id: string, worker: Employee, cfg: HundredfoldConfig = config, limitedHops = 0) {
  const { engines, calls } = scripted((_call, n) => (n <= limitedHops ? limited() : answer("served")));
  const { opts } = limitedTurn(id, worker, engines);
  await handleRateLimit({ ...opts, config: cfg });
  return calls.map((call) => who(call));
}

describe("a Codex session that falls back to a Claude account", () => {
  const codexSession = () => newSession({ ref: "web:codex", employeeName: "codex-worker", engine: "codex", model: SOL });

  it("drops the Codex model, so the account runs its own default", async () => {
    listModels();
    const id = codexSession();
    expect(await hop(id, codexWorker([TO_B]))).toEqual(["B/opus"]);
    expect(reg.getSession(id)!.model).toBeNull();
    expect(overrideOf(id)).toMatchObject({ originalEngine: "codex", originalModel: SOL, substituteTarget: { engine: "claude", profile: "B" } });
    expect((overrideOf(id)!.substituteTarget as Record<string, unknown>).model).toBeUndefined();
  });

  it("runs the Claude model Codex's map gives", async () => {
    listModels();
    const id = codexSession();
    expect(await hop(id, codexWorker([TO_B]), withMap("codex", { [SOL]: "haiku" }))).toEqual(["B/haiku"]);
    expect(reg.getSession(id)!.model).toBe("haiku");
  });

  it("keeps the mapped model on a second Claude account", async () => {
    listModels();
    const worker = codexWorker([TO_B, { engine: "claude", profile: "C" }]);
    expect(await hop(codexSession(), worker, withMap("codex", { [SOL]: "haiku" }), 1)).toEqual(["B/haiku", "C/haiku"]);
  });
});

describe("a Claude session whose map names a Codex model", () => {
  it("keeps its own model on another Claude account", async () => {
    listModels();
    const id = newSession();
    expect(await hop(id, employee({ fallback: [TO_B, TO_CODEX] }), withAccountMap({ opus: SOL }))).toEqual(["B/opus"]);
    expect(reg.getSession(id)!.model).toBe("opus");
  });

  it("still applies the map to Codex, on the default account's too", async () => {
    listModels();
    expect(await hop(newSession(), employee({ fallback: [TO_CODEX] }), withMap("claude", { opus: SOL }))).toEqual([SOL]);
  });

  it.each([
    ["a listed model", "sonnet"],
    ["a listed model's extended context", "sonnet[1m]"],
    ["an alias the catalogue leaves out", "fable"],
    ["a full id the catalogue leaves out", "claude-opus-5"],
    ["that id's extended context", "claude-opus-5[1m]"],
  ])("still applies an entry that names %s", async (_what, model) => {
    listModels();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    expect(await hop(newSession(), employee({ fallback: [TO_B] }), withAccountMap({ opus: model }))).toEqual([`B/${model}`]);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("fallbackModelMap"));
    warn.mockRestore();
  });

  it("passes over a Claude model spelled for another provider's engine", async () => {
    listModels();
    const claudeElsewhere = "anthropic:claude-opus-5";
    catalogue.value = { ...catalogue.value, hermes: { available: true, models: [{ id: claudeElsewhere }] } };
    expect(await hop(newSession(), employee({ fallback: [TO_B] }), withAccountMap({ opus: claudeElsewhere }))).toEqual(["B/opus"]);
  });

  it("keeps its own model, and says so, when the map names a model nothing serves", async () => {
    listModels();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    expect(await hop(newSession(), employee({ fallback: [TO_B] }), withAccountMap({ opus: "sonet" }))).toEqual(["B/opus"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("sonet"));
    warn.mockRestore();
  });
});
