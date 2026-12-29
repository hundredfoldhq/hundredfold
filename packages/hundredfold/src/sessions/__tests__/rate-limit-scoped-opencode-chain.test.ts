import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A department-scoped session on opencode walks its chain in order: opencode account links, then Claude account links,
 * then an OpenRouter opencode link (a model on the `openrouter` provider). The session stays scoped on every link, and a
 * link on an engine a scoped session may not use is skipped as `scoped`, whatever its place in the chain.
 */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
  getModelRegistry: () => ({}),
}));
let health: Record<string, { state: "exhausted"; until: string; recheckAt: string }> = {};
vi.mock("../../shared/engine-health.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/engine-health.js")>()),
  readEngineHealth: () => health,
}));

import { chooseSubstituteOrReason, type ChooseSubstituteInput } from "../rate-limit-substitute.js";
import { resolveSessionFallbackTarget, sessionFallbackView } from "../session-fallback.js";
import { sessionSubstituteScope } from "../substitute-filters.js";
import { setDepartmentScopeResolver, setEmployeeDepartmentResolver } from "../../work-items/department-scope.js";
import { claudeProfileFromDir } from "../../shared/claude-profile.js";
import { makeSession } from "./helpers/session-fixture.js";
import type { Employee, HundredfoldConfig, ModelRegistry } from "../../shared/types.js";

// The scoped opencode platform gate reads this: pinned, so these hold on a Windows runner too.
vi.mock("../../shared/gateway-platform.js", () => ({ gatewayPlatform: () => "linux" }));

const FRIEND = path.join(os.tmpdir(), "claude-scoped-chain-friend");
const friend = claudeProfileFromDir(FRIEND);
const engines = new Set(["claude", "codex", "pi", "opencode"]);

const CHAIN = [
  { engine: "opencode", model: "acct-b/model-1" },
  { engine: "opencode", model: "acct-c/model-1" },
  { engine: "codex" },
  { engine: "claude", profile: "friend", model: "sonnet" },
  { engine: "opencode", model: "openrouter/vendor/model-2" },
];

const config = {
  engines: {
    default: "claude",
    claude: { bin: "claude", model: "opus", accounts: { friend: { configDir: FRIEND } } },
    codex: { bin: "codex", model: "gpt" },
    opencode: { bin: "opencode", mode: "server", model: "acct-a/model-1" },
  },
} as unknown as HundredfoldConfig;
const employee = { name: "lab-dev", engine: "opencode", model: "acct-a/model-1", fallback: CHAIN } as unknown as Employee;
const scoped = () => makeSession({ engine: "opencode", model: "acct-a/model-1", employee: "lab-dev", scopeDepartment: "lab" });

function decide(over: Partial<ChooseSubstituteInput> = {}) {
  return chooseSubstituteOrReason({ config, engines, session: scoped(), employee, account: "opencode", remote: undefined, remoteTarget: {}, ...over });
}

const OWN = "opencode||acct-a/model-1";
const run = (position: number, ...tried: string[]) => ({ position, tried: [OWN, ...tried] });

beforeEach(() => { health = {}; });
afterEach(() => { setDepartmentScopeResolver(null); setEmployeeDepartmentResolver(null); });

describe("a department-scoped opencode session's chain", () => {
  it("is walked in order: opencode accounts, then the Claude account, then OpenRouter, skipping the engine it may not use", () => {
    const hop1 = decide();
    expect(hop1.choice).toMatchObject({ engine: "opencode", model: "acct-b/model-1" });
    expect(hop1.next?.link.key).toBe("opencode||acct-b/model-1");

    const hop2 = decide({ run: run(1, "opencode||acct-b/model-1") });
    expect(hop2.choice).toMatchObject({ engine: "opencode", model: "acct-c/model-1" });

    // codex sits between them and is passed over, with the reason, to the Claude account link.
    const hop3 = decide({ run: run(2, "opencode||acct-b/model-1", "opencode||acct-c/model-1") });
    expect(hop3.next?.link.key).toBe("claude|friend|sonnet");
    expect(hop3.next?.skipped).toEqual([{ key: "codex||", reason: "scoped" }]);
    expect(hop3.choice).toMatchObject({ engine: "claude", model: "sonnet", claudeProfile: friend });

    const hop4 = decide({ run: run(4, "opencode||acct-b/model-1", "opencode||acct-c/model-1", "claude|friend|sonnet") });
    expect(hop4.choice).toMatchObject({ engine: "opencode", model: "openrouter/vendor/model-2" });

    const end = decide({ run: run(5, "opencode||acct-b/model-1", "opencode||acct-c/model-1", "claude|friend|sonnet", "opencode||openrouter/vendor/model-2") });
    expect(end.choice).toBeUndefined();
  });

  it("skips a link at its limit and goes on in order", () => {
    health = { "opencode/acct-b": { state: "exhausted", until: new Date(Date.now() + 3600_000).toISOString(), recheckAt: new Date(Date.now() + 3600_000).toISOString() } };
    expect(decide().next).toMatchObject({ link: { key: "opencode||acct-c/model-1" }, skipped: [{ key: "opencode||acct-b/model-1", reason: "exhausted" }] });
  });

  it("is the same chain for an unscoped session, except that engine it may use", () => {
    const open = decide({ session: makeSession({ engine: "opencode", model: "acct-a/model-1", employee: "lab-dev" }), run: run(2, "opencode||acct-b/model-1", "opencode||acct-c/model-1") });
    expect(open.next?.link.key).toBe("codex||");
    expect(open.next?.skipped).toEqual([]);
  });

  it("a scoped session's substitute scope is scoped, wherever its employee sits", () => {
    expect(sessionSubstituteScope(scoped(), employee, config)).toMatchObject({ scoped: true, remote: false });
  });
});

describe("a scoped session's chain while opencode is not in server mode", () => {
  const claudeChain = [{ engine: "opencode", model: "acct-b/model-1" }, { engine: "claude", profile: "friend", model: "sonnet" }, { engine: "opencode", model: "openrouter/vendor/model-2" }];
  const claudeEmployee = { name: "lab-dev", engine: "claude", model: "opus", fallback: claudeChain } as unknown as Employee;
  const claudeSession = () => makeSession({ engine: "claude", model: "opus", employee: "lab-dev", scopeDepartment: "lab" });
  const registry = {
    claude: { name: "claude", available: true, defaultModel: "opus", models: [{ id: "opus" }, { id: "sonnet" }] },
    opencode: { name: "opencode", available: true, defaultModel: "acct-a/model-1", models: ["acct-b/model-1", "openrouter/vendor/model-2"].map((id) => ({ id })) },
  } as unknown as ModelRegistry;

  for (const [label, opencode] of [["run", { bin: "opencode", mode: "run", model: "acct-a/model-1" }], ["unset (which is run)", { bin: "opencode", model: "acct-a/model-1" }]] as const) {
    const runConfig = { ...config, engines: { ...config.engines, opencode } } as unknown as HundredfoldConfig;

    it(`walks past an opencode link to the Claude link after it, in ${label} mode: no turn on opencode would run`, () => {
      const decided = chooseSubstituteOrReason({ config: runConfig, engines, session: claudeSession(), employee: claudeEmployee, account: "claude", remote: undefined, remoteTarget: {} });
      expect(decided.choice).toMatchObject({ engine: "claude", model: "sonnet", claudeProfile: friend });
      expect(decided.next?.skipped).toEqual([{ key: "opencode||acct-b/model-1", reason: "scoped" }]);
    });

    it(`shows the same in the session's fallback view in ${label} mode`, () => {
      expect(resolveSessionFallbackTarget(runConfig, registry, claudeSession(), claudeEmployee)).toMatchObject({ engine: "claude" });
      const view = sessionFallbackView(runConfig, registry, claudeSession(), claudeEmployee);
      expect(view.chain.links.filter((link) => link.engine === "opencode").map((link) => link.skip)).toEqual(["scoped", "scoped"]);
      expect(view.allowedEngines).toEqual(["claude"]);
    });
  }
});

describe("what the session shows as its next fallback", () => {
  const registry = {
    claude: { name: "claude", available: true, defaultModel: "opus", models: [{ id: "opus" }, { id: "sonnet" }] },
    codex: { name: "codex", available: true, defaultModel: "gpt", models: [{ id: "gpt" }] },
    opencode: { name: "opencode", available: true, defaultModel: "acct-a/model-1", models: ["acct-a/model-1", "acct-b/model-1", "acct-c/model-1", "openrouter/vendor/model-2"].map((id) => ({ id })) },
  } as unknown as ModelRegistry;

  it("is the first link a scoped session may take, never one on an engine it may not use", () => {
    const first = resolveSessionFallbackTarget(config, registry, scoped(), employee);
    expect(first).toMatchObject({ engine: "opencode", model: "acct-b/model-1" });
    const codexFirst = { ...employee, fallback: [{ engine: "codex" }, { engine: "claude", profile: "friend", model: "sonnet" }] } as unknown as Employee;
    expect(resolveSessionFallbackTarget(config, registry, scoped(), codexFirst)).toMatchObject({ engine: "claude" });
    // The chain it shows is the whole chain, in order, with the engine it may not use marked as skipped.
    const view = sessionFallbackView(config, registry, scoped(), employee);
    expect(view.chain.links.map((link) => link.key)).toEqual([OWN, "opencode||acct-b/model-1", "opencode||acct-c/model-1", "codex||", "claude|friend|sonnet", "opencode||openrouter/vendor/model-2"]);
    expect(view.chain.links.find((link) => link.engine === "codex")?.skip).toBe("scoped");
    expect(view.chain.links.filter((link) => link.skip === undefined).map((link) => link.engine)).toEqual(["opencode", "opencode", "opencode", "claude", "opencode"]);
    expect(view.chain.next).toBe("opencode||acct-b/model-1");
    expect(view.allowedEngines.sort()).toEqual(["claude", "opencode"]);
    const onlyCodex = { ...employee, fallback: [{ engine: "codex" }] } as unknown as Employee;
    expect(resolveSessionFallbackTarget(config, registry, scoped(), onlyCodex)).toBeNull();
  });
});
