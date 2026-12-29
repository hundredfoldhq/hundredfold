import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claudeProfileFromDir } from "../../shared/claude-profile.js";
import type { UsageSample } from "../../shared/claude-usage-history.js";
import type { AccountBoost } from "../../shared/account-boost-store.js";
import { getModelRegistry } from "../../shared/models.js";
import { setDepartmentScopeResolver, setEmployeeDepartmentResolver } from "../../work-items/department-scope.js";
import type { Employee, HundredfoldConfig } from "../../shared/types.js";
import { boostRouteAtCreation, type BoostRouteArgs } from "../account-boost.js";

/**
 * Where a boost applies and where it must not (the decision every start path asks): the session starts on the boosted
 * account, and everything the operator or the agent chose, and every account the session could not otherwise use,
 * routes as it always did.
 */

const DIR_SPARE = "/srv/operator/.claude-spare";
const DIR_WORK = "/srv/operator/.claude-work";
const SPARE = `claude:${claudeProfileFromDir(DIR_SPARE).key}`;
const NOW = new Date("2026-12-01T12:00:00.000Z");
const HOUR = 3_600_000;

const config = {
  engines: {
    default: "claude",
    claude: { bin: "claude", model: "opus", accounts: { spare: { configDir: DIR_SPARE }, work: { configDir: DIR_WORK } } },
    codex: { bin: "codex", model: "gpt-5.6-sol", fallbackModelMap: { "gpt-5.6-sol": "sonnet" } },
    opencode: { bin: "opencode", model: "opencode/big-pickle" },
  },
  models: {
    claude: { default: "opus", models: [{ id: "opus" }, { id: "sonnet" }] },
    codex: { default: "gpt-5.6-sol", models: [{ id: "gpt-5.6-sol" }] },
    opencode: { default: "opencode/big-pickle", models: [{ id: "opencode/big-pickle" }] },
  },
} as unknown as HundredfoldConfig;

const boostOf = (account: string, over: Partial<AccountBoost> = {}): AccountBoost =>
  ({ account, startedAt: NOW.toISOString(), endsAt: new Date(NOW.getTime() + 6 * HOUR).toISOString(), endsAtSource: "custom", ...over });

const used = (percent: number): UsageSample => ({ at: NOW.getTime() - 60_000, windows: [{ name: "7d", usedPercent: percent, resetsAt: Math.floor((NOW.getTime() + 6 * HOUR) / 1000) }] });
const agent = (over: Partial<Employee> = {}): Employee => ({ name: "worker", displayName: "Worker", department: "platform", rank: "employee", engine: "claude", model: "opus", persona: "p", ...over } as Employee);

function route(over: Partial<BoostRouteArgs> = {}) {
  return boostRouteAtCreation({
    config, engine: "claude", model: "opus", claudeAvailable: true, registry: getModelRegistry(config), now: NOW,
    inputs: { boost: boostOf(SPARE), health: {}, limits: { [SPARE]: used(30) } },
    ...over,
  });
}

beforeAll(() => {
  setEmployeeDepartmentResolver((name) => (name === "lab-dev" ? "lab" : "platform"));
  setDepartmentScopeResolver((department) => (department === "lab" ? "scoped" : "open"));
});
afterAll(() => {
  setEmployeeDepartmentResolver(null);
  setDepartmentScopeResolver(null);
});

describe("boostRouteAtCreation: where it applies", () => {
  it("puts a Claude session on the boosted declared account, and says the boost chose it", () => {
    const result = route({ employee: agent() });
    expect(result).toMatchObject({ engine: "claude", moved: false, claudeConfigDir: DIR_SPARE });
    expect(result!.accountPick).toMatchObject({ picked: SPARE, reason: "boost", boostEndsAt: boostOf(SPARE).endsAt, trigger: "start" });
    expect(result!.accountPick.candidates).toEqual([expect.objectContaining({ account: SPARE, label: "spare", state: "fresh", headroomPercent: 70 })]);
  });

  it("pins nothing when the boosted account is already the one the session would run as", () => {
    const result = route({ employee: agent({ claudeConfigDir: DIR_SPARE }) });
    expect(result?.accountPick.picked).toBe(SPARE);
    expect(result).not.toHaveProperty("claudeConfigDir");
  });

  it("pins an agent on another profile to the boosted account", () => {
    expect(route({ employee: agent({ claudeConfigDir: DIR_WORK }) })).toMatchObject({ claudeConfigDir: DIR_SPARE });
  });

  it("boosts the default login with no directory, for a session of the instance default and an agent with no profile", () => {
    const inputs = { boost: boostOf("claude"), health: {}, limits: { claude: used(10) } };
    expect(route({ inputs })).toMatchObject({ accountPick: { picked: "claude", reason: "boost" } });
    expect(route({ inputs, employee: agent() })).not.toHaveProperty("claudeConfigDir");
  });

  it("moves an agent on another engine to Claude, with the model its engine maps to", () => {
    const result = route({ employee: agent({ engine: "codex", model: "gpt-5.6-sol" }), engine: "codex", model: "gpt-5.6-sol" });
    expect(result).toMatchObject({ engine: "claude", moved: true, model: "sonnet", claudeConfigDir: DIR_SPARE });
  });

  it("leaves a moved session on Claude's own default model when its engine maps none", () => {
    const result = route({ employee: agent({ engine: "opencode", model: "opencode/big-pickle" }), engine: "opencode", model: "opencode/big-pickle" });
    expect(result).toMatchObject({ engine: "claude", moved: true });
    expect(result).not.toHaveProperty("model");
  });

  it("applies to a session of no agent whose default engine is another one", () => {
    expect(route({ engine: "codex", model: undefined })).toMatchObject({ engine: "claude", moved: true });
  });
});

describe("boostRouteAtCreation: where it must not", () => {
  it.each([
    ["the caller named an engine, a model or a profile", { named: true }],
    ["there is no boost", { inputs: { health: {}, limits: { [SPARE]: used(30) } } }],
    ["the Claude engine cannot run here", { claudeAvailable: false }],
    ["the boosted account is no longer declared", { inputs: { boost: boostOf("claude:deadbeef"), health: {} } }],
    ["the boosted account is a remote one", { inputs: { boost: boostOf("claude@ops@host:abc12345"), health: {} } }],
  ] as const)("starts the session as it always did when %s", (_why, over) => {
    expect(route({ employee: agent(), ...over })).toBeUndefined();
  });

  it("leaves a session alone once the account is at its limit, and takes it up again when it is back", () => {
    const out = { [SPARE]: { state: "exhausted" as const, until: new Date(NOW.getTime() + 2 * HOUR).toISOString(), recheckAt: new Date(NOW.getTime() + 2 * HOUR).toISOString() } };
    expect(route({ employee: agent(), inputs: { boost: boostOf(SPARE), health: out, limits: { [SPARE]: used(100) } } })).toBeUndefined();
    expect(route({ employee: agent(), inputs: { boost: boostOf(SPARE), health: {}, limits: { [SPARE]: used(30) } } })).toBeDefined();
  });

  it("leaves an agent on another host alone", () => {
    expect(route({ employee: agent({ remoteHost: "build.example", remoteUser: "ops" } as Partial<Employee>) })).toBeUndefined();
  });

  it("boosts an agent confined to a department like any other: it runs on Claude only", () => {
    expect(route({ employee: agent({ name: "lab-dev", department: "lab" }) })).toMatchObject({ engine: "claude", moved: false, claudeConfigDir: DIR_SPARE });
  });

  it("cannot put an agent whose own login is a named profile on the default login", () => {
    const inputs = { boost: boostOf("claude"), health: {}, limits: { claude: used(10) } };
    expect(route({ inputs, employee: agent({ claudeConfigDir: DIR_WORK }) })).toBeUndefined();
    expect(route({ inputs: { ...inputs, boost: boostOf(SPARE) }, employee: agent({ claudeConfigDir: DIR_WORK }) })).toBeDefined();
  });

  it("keeps an agent with CLI flags written for its own engine on that engine, but boosts one that stays on Claude", () => {
    expect(route({ employee: agent({ engine: "codex", cliFlags: ["--search"] }), engine: "codex" })).toBeUndefined();
    expect(route({ employee: agent({ cliFlags: ["--chrome"] }) })).toMatchObject({ moved: false });
  });
});
