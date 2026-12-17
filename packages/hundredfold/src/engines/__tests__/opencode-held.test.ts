import { describe, expect, it, vi } from "vitest";
import { checkHeldOpencodeSession, heldServerEnvironment, toolOutsideList } from "../opencode-held.js";
import type { HeldTurn } from "../../sessions/held/turn.js";

const api = vi.hoisted(() => ({ request: vi.fn(), ready: vi.fn() }));
vi.mock("../opencode-v2-api.js", async (original) => ({ ...await original<object>(), v2Request: api.request, v2WaitMcpReady: api.ready }));

const held: HeldTurn = { sessionId: "s", engine: "opencode", toolset: "held-chat", tools: ["held_check"], serverName: "hundredfold", version: "2.0.32" };

describe("the second check of a held opencode session's calls", () => {
  it("takes a call to a tool on the list for what it is, and any other, or one with no name, for outside it", () => {
    expect(toolOutsideList(held, "hundredfold_held_check")).toBe(false);
    expect(toolOutsideList(held, "bash")).toBe(true);
    expect(toolOutsideList(held, "hundredfold_other")).toBe(true);
    expect(toolOutsideList(held, "other_held_check")).toBe(true);
    expect(toolOutsideList(held, undefined)).toBe(true);
  });
});

describe("what a held opencode server is started with", () => {
  const own = { home: "/own/home", config: "/own/config", state: "/own/state" };
  const real = { data: "/real/data", cache: "/real/cache" };

  it("has a home, configuration and state of its own, and the usual data folder where its sign-in is", () => {
    const env = heldServerEnvironment({ HOME: "/real/home", XDG_CONFIG_HOME: "/real/config", PATH: "/bin" }, own, real);
    expect(env).toMatchObject({ HOME: "/own/home", XDG_CONFIG_HOME: "/own/config", XDG_STATE_HOME: "/own/state", XDG_DATA_HOME: "/real/data", XDG_CACHE_HOME: "/real/cache", PATH: "/bin" });
  });

  it("loses the user's other ways of giving opencode configuration, and keeps the gateway's own staged file", () => {
    const env = heldServerEnvironment({ OPENCODE_CONFIG: "/staged.json", OPENCODE_CONFIG_DIR: "/users", OPENCODE_CONFIG_CONTENT: "{}", OPENCODE_PERMISSION: "{}" }, own, real);
    expect(env).toMatchObject({ OPENCODE_CONFIG: "/staged.json" });
    for (const name of ["OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG_CONTENT", "OPENCODE_PERMISSION"]) expect(env).not.toHaveProperty(name);
  });
});

describe("the read-back of a held opencode session", () => {
  const timing = { mcpMs: 50, agentMs: 50, settleMs: 0, pollMs: 5 };
  const server = {} as never;
  const names = ["hundredfold_held_check"];
  const holding = [{ action: "*", resource: "*", effect: "deny" }, { action: names[0], resource: "*", effect: "allow" }];

  it("lets a session through that is held to the gateway's tools", async () => {
    api.ready.mockResolvedValue([]);
    api.request.mockImplementation(async (_s: unknown, _m: string, route: string) => (route === "/api/agent" ? [{ name: "agent-1", permissions: holding }] : { permissions: [] }));
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toBeUndefined();
  });

  it("calls an answer that was read and is wrong loose", async () => {
    api.ready.mockResolvedValue([]);
    api.request.mockImplementation(async (_s: unknown, _m: string, route: string) => (route === "/api/agent" ? [{ name: "agent-1", permissions: [...holding, { action: "bash", resource: "*", effect: "allow" }] }] : { permissions: [] }));
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toMatchObject({ kind: "loose" });
    expect(await checkHeldOpencodeSession(server, held, "s", undefined, timing)).toMatchObject({ kind: "loose" });
  });

  it("calls an error while reading missing, not loose: the engine did not answer", async () => {
    api.ready.mockResolvedValue([]);
    api.request.mockImplementation(async (_s: unknown, _m: string, route: string) => {
      if (route === "/api/agent") return [{ name: "agent-1", permissions: holding }];
      throw new Error("socket hang up");
    });
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toMatchObject({ kind: "missing" });
    api.ready.mockRejectedValue(new Error("timed out"));
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toMatchObject({ kind: "missing" });
  });
});
