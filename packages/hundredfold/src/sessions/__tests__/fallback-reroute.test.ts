import path from "node:path";
import os from "node:os";
import { describe, expect, it, vi } from "vitest";

/** A new session whose target is out of allowance starts on the first healthy link of its chain, with a run that starts there. */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  getModelRegistry: () => ({}),
}));
import { rerouteAtCreation } from "../fallback-reroute.js";
import { reroutedSessionMeta } from "../engine-override-window.js";
import { availabilityRegistry } from "../availability-registry.js";
import { claudeProfileFromDir } from "../../shared/claude-profile.js";
import { logger } from "../../shared/logger.js";
import type { Employee, HundredfoldConfig } from "../../shared/types.js";

const NOW = new Date("2026-10-19T10:00:00.000Z");
const HOUR = 3600_000;
const spent = (hours = 1) => ({ state: "exhausted" as const, until: new Date(NOW.getTime() + hours * HOUR).toISOString(), recheckAt: new Date(NOW.getTime() + hours * HOUR).toISOString() });
const WORK = path.join(os.tmpdir(), "claude-reroute-work");
const workKey = `claude:${claudeProfileFromDir(WORK).key}`;

const config = (claude: Record<string, unknown> = {}) => ({
  engines: { default: "claude", claude: { bin: "claude", model: "opus", accounts: { work: { configDir: WORK } }, ...claude }, codex: { bin: "codex", model: "gpt" }, opencode: { bin: "opencode" } },
}) as unknown as HundredfoldConfig;
const installed = (...names: string[]) => availabilityRegistry({}, (name) => names.includes(name));
const args = (over: Record<string, unknown> = {}) => ({
  config: config({ fallback: ["codex"] }), engine: "claude", model: "opus", registry: installed("claude", "codex", "opencode"), health: {}, scope: { scoped: false, remote: false }, now: NOW, ...over,
});

describe("rerouteAtCreation", () => {
  it("leaves a target with allowance where it is", () => {
    expect(rerouteAtCreation(args())).toBeUndefined();
    expect(rerouteAtCreation(args({ health: { claude: { state: "degraded", until: spent().until } } }))).toBeUndefined();
  });

  it("starts on the first healthy link, recording the way back and a run that starts at that link", () => {
    const choice = rerouteAtCreation(args({ health: { claude: spent(2) } }))!;
    expect(choice.engine).toBe("codex");
    expect(choice.reroute).toMatchObject({
      from: "claude", model: "opus", target: { engine: "codex" },
      run: { source: "engine", position: 1, tried: ["claude||opus"], startedAt: NOW.toISOString() },
    });
    expect(choice.reroute.until.getTime()).toBe(NOW.getTime() + 2 * HOUR);
  });

  it("skips a link at its limit, and one that cannot be used", () => {
    const choice = rerouteAtCreation(args({
      config: config({ fallback: ["codex", "opencode", "claude:work"] }), registry: installed("claude", "opencode"),
      health: { claude: spent(), opencode: spent() },
    }))!;
    // codex is not installed, opencode is out: the account link is next.
    expect(choice).toMatchObject({ engine: "claude", reroute: { account: { substitute: workKey, configDir: WORK }, run: { position: 3 } } });
  });

  it("hands the preference back when nothing in the chain is healthy and usable", () => {
    expect(rerouteAtCreation(args({ health: { claude: spent(), codex: spent() } }))).toBeUndefined();
    expect(rerouteAtCreation(args({ registry: installed("claude"), health: { claude: spent() } }))).toBeUndefined();
    expect(rerouteAtCreation(args({ config: config(), health: { claude: spent() } }))).toBeUndefined();
  });

  it("takes the agent's chain over the engine's, and the model its link names", () => {
    const employee = { name: "e", engine: "claude", fallback: [{ engine: "opencode", model: "x/model-x" }] } as Employee;
    const choice = rerouteAtCreation(args({ employee, health: { claude: spent() } }))!;
    expect(choice).toMatchObject({ engine: "opencode", model: "x/model-x", reroute: { run: { source: "employee" }, target: { engine: "opencode", model: "x/model-x" } } });
  });

  it("does not carry the target's model to another engine, and reads the model a link inherits as none", () => {
    expect(rerouteAtCreation(args({ health: { claude: spent() } }))!.model).toBeUndefined();
  });

  it("starts on another engine with the model the chat's own engine's map gives, when that engine lists it", () => {
    const listed = (...ids: string[]) => ({ available: true, models: ids.map((id) => ({ id })) });
    const registry = { claude: listed("opus"), codex: listed("gpt", "gpt-mapped") };
    const start = (to: string, model: string | null = "opus") => rerouteAtCreation(args({
      config: config({ fallback: ["codex"], fallbackModelMap: { opus: to } }), model, health: { claude: spent() }, registry,
    }))!;

    expect(start("gpt-mapped")).toMatchObject({ engine: "codex", model: "gpt-mapped", reroute: { model: "opus", target: { engine: "codex", model: "gpt-mapped" } } });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    expect(start("not-served").model).toBeUndefined();
    warn.mockRestore();
    expect(start("gpt-mapped", null).model).toBeUndefined();
  });

  it("keeps the agent's model on a link on the same engine that names none, through the limited account's map", () => {
    const onWork = (claude: Record<string, unknown>) => rerouteAtCreation(args({
      config: config({ fallback: ["claude:work"], ...claude }), model: "fable", health: { claude: spent() },
    }));

    expect(onWork({})).toMatchObject({ engine: "claude", model: "fable", reroute: { model: "fable" } });
    expect(onWork({ fallbackModelMap: { fable: "sonnet" } })).toMatchObject({ engine: "claude", model: "sonnet", reroute: { model: "fable" } });
    // A mapped model the engine does not list would refuse the session, so the agent's own is kept, and the log says so.
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const registry = { claude: { available: true, models: [{ id: "fable" }, { id: "sonnet" }] } };
    expect(rerouteAtCreation(args({
      config: config({ fallback: ["claude:work"], fallbackModelMap: { fable: "no-such-model" } }), model: "fable", health: { claude: spent() }, registry,
    }))).toMatchObject({ model: "fable" });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no-such-model"));
    warn.mockRestore();
  });

  it("starts a new session past a spent subscription provider", () => {
    const employee = { name: "o", engine: "opencode", fallback: [{ engine: "opencode", model: "go-b/model-x" }, { engine: "opencode", model: "router/model-x" }] } as Employee;
    const held = { "opencode/opencode-go": { state: "exhausted" as const, failureClass: "quota" as const, until: new Date(NOW.getTime() + HOUR).toISOString() } };

    expect(rerouteAtCreation(args({ engine: "opencode", model: "opencode-go/model-x", config: config({}), employee, health: held })))
      .toMatchObject({ engine: "opencode", model: "go-b/model-x" });
  });

  it("starts a new session past an opencode model the account cannot use, while the provider's other models stay usable", () => {
    const employee = { name: "o", engine: "opencode", fallback: [{ engine: "opencode", model: "opencode-go/model-y" }] } as Employee;
    const health = { "opencode/opencode-go/model-x": { state: "exhausted" as const, failureClass: "model-access" as const, until: new Date(NOW.getTime() + HOUR).toISOString() } };
    const own = (model: string) => rerouteAtCreation(args({ engine: "opencode", model, config: config({}), employee, health }));

    expect(own("opencode-go/model-x")).toMatchObject({ engine: "opencode", model: "opencode-go/model-y" });
    expect(own("opencode-go/model-y")).toBeUndefined();
  });

  it("holds an opencode target's limit under its provider", () => {
    const choice = rerouteAtCreation(args({
      engine: "opencode", model: "x/model-x", config: config({}), registry: installed("claude", "opencode"),
      employee: { name: "o", engine: "opencode", fallback: [{ engine: "opencode", model: "y/model-y" }, { engine: "claude" }] } as Employee,
      health: { "opencode/x": spent() },
    }))!;
    expect(choice.engine).toBe("opencode");
    expect(choice.model).toBe("y/model-y");
  });

  it("never lands on a non-Claude link for a department-scoped session", () => {
    expect(rerouteAtCreation(args({ scope: { scoped: true, remote: false }, health: { claude: spent() } }))).toBeUndefined();
  });

  it("turns into the override a swap parks, plus the run", () => {
    const choice = rerouteAtCreation(args({ health: { claude: spent() } }))!;
    expect(reroutedSessionMeta(choice.reroute, { kept: true }, NOW)).toEqual({
      kept: true,
      engineOverride: {
        originalEngine: "claude", originalEngineSessionId: null, originalModel: "opus", until: choice.reroute.until.toISOString(), syncSince: NOW.toISOString(),
        substituteTarget: { engine: "codex" },
      },
      // `at` is the key of the link the run starts on, which finds it again if the chain is re-ordered meanwhile.
      fallbackRun: { source: "engine", position: 1, at: "codex||", tried: ["claude||opus"], startedAt: NOW.toISOString() },
    });
  });

  it("records another Claude account as an account swap on the override", () => {
    const choice = rerouteAtCreation(args({ config: config({ fallback: ["claude:work"] }), health: { claude: spent() } }))!;
    expect(reroutedSessionMeta(choice.reroute, null, NOW)).toMatchObject({
      engineOverride: { originalAccount: "claude", substituteAccount: workKey, substituteConfigDir: WORK, substituteTarget: { engine: "claude", profile: "work" } },
    });
  });
});
