import { describe, expect, it } from "vitest";
import { configuredEngineNames } from "../engine-limits-configured.js";
import type { Employee, HundredfoldConfig } from "../types.js";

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
