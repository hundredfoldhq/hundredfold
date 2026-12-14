import { describe, expect, it } from "vitest";
import {
  configuredEngineNames,
  scopeEngineLimitsToConfigured,
  shownEngineNames,
} from "../engine-limits-configured.js";
import type { Employee, EngineLimitsResponse, HundredfoldConfig } from "../types.js";

function config(engines: Record<string, unknown>): HundredfoldConfig {
  return {
    gateway: { port: 7799, host: "127.0.0.1" },
    engines: { default: "claude", claude: { bin: "claude", model: "opus" }, ...engines },
  } as unknown as HundredfoldConfig;
}

function employee(over: Partial<Employee>): Employee {
  return {
    name: "worker", displayName: "Worker", department: "platform", rank: "employee",
    engine: "claude", model: "opus", persona: "p", ...over,
  } as Employee;
}

const snapshot = (name: string): EngineLimitsResponse["engines"][string] => ({
  name, available: true, status: "live", source: "test",
  refreshedAt: new Date(0).toISOString(), models: [],
});

function response(names: string[], accounts?: Record<string, string[]>): EngineLimitsResponse {
  return {
    generatedAt: new Date(0).toISOString(),
    default: "claude",
    engines: Object.fromEntries(names.map((name) => [name, snapshot(name)])),
    ...(accounts
      ? {
          accounts: Object.fromEntries(Object.entries(accounts).map(([engine, keys]) => [
            engine,
            keys.map((account) => ({
              ...snapshot(engine), account, label: account,
              location: { kind: "local" as const }, employees: [],
            })),
          ])),
        }
      : {}),
  };
}

describe("configuredEngineNames", () => {
  it("counts the default and every engine with a config block, and no merely supported engine", () => {
    const names = configuredEngineNames(config({ codex: { bin: "codex" }, opencode: {} }));
    expect([...names].sort()).toEqual(["claude", "codex", "opencode"]);
    expect(names.has("grok")).toBe(false);
    expect(names.has("musecode")).toBe(false);
  });

  it("counts an engine an employee runs on, even with no block of its own", () => {
    const names = configuredEngineNames(config({}), [employee({ engine: "pi" })]);
    expect(names.has("pi")).toBe(true);
  });

  it("counts engines named by config and employee fallback chains, legacy strings included", () => {
    const names = configuredEngineNames(
      config({
        claude: {
          fallback: ["codex", { engine: "opencode", model: "anthropic/opus" }],
          accounts: { work: { fallback: ["pi"] } },
        },
      }),
      [employee({ fallback: [{ engine: "grok" }] })],
    );
    expect([...names].filter((name) => name !== "claude").sort()).toEqual(["codex", "grok", "opencode", "pi"]);
  });

  it("treats a named Claude profile as Claude in use", () => {
    const names = configuredEngineNames(config({}), [employee({ engine: "codex", claudeConfigDir: "/tmp/profile" })]);
    expect(names.has("claude")).toBe(true);
  });
});

const EVERY = new Set(["claude", "codex", "grok", "hermes", "musecode", "opencode", "pi"]);
const inUse = (engine: string) => [employee({ engine })];

describe("shownEngineNames", () => {
  const blocks = config({ codex: {}, grok: {}, hermes: {}, opencode: {} });
  const shown = (evidence: Partial<Parameters<typeof shownEngineNames>[2]>, employees: Employee[] = inUse("opencode")) =>
    [...shownEngineNames(blocks, employees, { installed: EVERY, ...evidence })].sort();

  it("hides engines that only have a config block and are not installed", () => {
    expect(shown({ installed: new Set(["claude", "opencode", "musecode"]) })).toEqual(["claude", "opencode"]);
  });

  it("hides an installed engine that was never signed in and nothing uses", () => {
    expect(shown({ logins: [{ engine: "codex" }, { engine: "grok" }] })).toEqual(["claude", "opencode"]);
  });

  it("shows an installed engine that is signed in, or has a quota reading, though nothing uses it", () => {
    expect(shown({
      logins: [{ engine: "codex", signedIn: true }],
      readings: { grok: snapshot("grok"), hermes: { ...snapshot("hermes"), status: "static" } },
    })).toEqual(["claude", "codex", "grok", "opencode"]);
  });

  it("does not take opencode's metered estimate as a sign-in", () => {
    expect(shown({ readings: { opencode: snapshot("opencode") } }, [])).toEqual(["claude"]);
  });

  it("takes a declared opencode account whose key is set as a sign-in", () => {
    const account = response(["opencode"], { opencode: ["opencode:extra"] });
    Object.assign(account.accounts!.opencode![0]!, { keySet: true });
    const scoped = scopeEngineLimitsToConfigured(account, blocks, [], EVERY);
    expect(Object.keys(scoped.engines)).toEqual(["opencode"]);
  });

  it("shows an engine in use whatever its login says, through a fallback chain too", () => {
    expect(shown({}, [employee({ fallback: [{ engine: "codex" }] })])).toEqual(["claude", "codex"]);
  });

  it("hides an engine in use that is installed nowhere", () => {
    expect(shown({ installed: new Set(["claude"]) }, inUse("codex"))).toEqual(["claude"]);
  });

  it("shows no engine that is neither configured nor used, signed in or not", () => {
    expect(shown({ logins: [{ engine: "pi", signedIn: true }] })).not.toContain("pi");
  });
});

describe("scopeEngineLimitsToConfigured", () => {
  it("says an engine only a remote host has is not on the gateway, and drops the gateway's Claude accounts", () => {
    const body = response(["claude"], { claude: ["claude", "claude:remote"] });
    body.engines.claude = { ...body.engines.claude!, available: false, status: "unavailable", unsupportedReason: "Claude CLI is not installed." };
    body.accounts!.claude![1]!.location = { kind: "remote", host: "buildbox" };
    const scoped = scopeEngineLimitsToConfigured(body, config({}), [], new Set(["claude"]));
    expect(scoped.engines.claude!.unsupportedReason).toMatch(/Not installed on the gateway/);
    expect(scoped.accounts!.claude!.map((account) => account.account)).toEqual(["claude:remote"]);
  });

  it("keeps exactly the configured engines and their accounts", () => {
    const scoped = scopeEngineLimitsToConfigured(
      response(["claude", "codex", "grok", "musecode"], { claude: ["claude", "claude:ab12cd34"], grok: ["grok"] }),
      config({ codex: {} }),
      inUse("codex"),
      EVERY,
    );
    expect(Object.keys(scoped.engines).sort()).toEqual(["claude", "codex"]);
    expect(Object.keys(scoped.accounts ?? {})).toEqual(["claude"]);
    expect(scoped.default).toBe("claude");
    expect(scoped.generatedAt).toBe(new Date(0).toISOString());
  });

  it("leaves a response with no accounts block free of one", () => {
    const scoped = scopeEngineLimitsToConfigured(response(["claude", "grok"]), config({}), [], EVERY);
    expect(Object.keys(scoped.engines)).toEqual(["claude"]);
    expect(scoped.accounts).toBeUndefined();
  });

  it("drops an accounts block whose every engine was filtered out", () => {
    const scoped = scopeEngineLimitsToConfigured(
      response(["claude", "grok"], { grok: ["grok", "grok:ab12cd34"] }),
      config({}),
      [],
      EVERY,
    );
    expect(Object.keys(scoped.engines)).toEqual(["claude"]);
    expect(scoped.accounts).toBeUndefined();
  });
});
