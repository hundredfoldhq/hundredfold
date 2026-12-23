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

  it("loses the user's other ways of giving opencode configuration, and is given the gateway's own staged file", () => {
    const inherited = {
      OPENCODE_CONFIG: "/users.json",
      OPENCODE_CONFIG_DIR: "/users",
      OPENCODE_CONFIG_CONTENT: "{}",
      OPENCODE_CLI_CONFIG_CONTENT: "{}",
      OPENCODE_PERMISSION: "{}",
      OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "0",
      OPENCODE_FLAGS: "all",
    };
    const env = heldServerEnvironment(inherited, own, real);
    for (const name of Object.keys(inherited)) expect(env).not.toHaveProperty(name);
    expect(heldServerEnvironment(inherited, own, real, "/staged.json")).toMatchObject({ OPENCODE_CONFIG: "/staged.json" });
  });

  it("keeps its own home over an inherited OPENCODE_TEST_HOME", () => {
    expect(heldServerEnvironment({ OPENCODE_TEST_HOME: "/users" }, own, real)).toMatchObject({ OPENCODE_TEST_HOME: own.home });
  });

  it.each(["0", "", "false"])("switches project configuration off over an inherited OPENCODE_CONFIG_PROJECT_DISABLE of %j", (value) => {
    const env = heldServerEnvironment({ OPENCODE_CONFIG_PROJECT_DISABLE: value }, own, real);
    expect(env).toMatchObject({ OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1" });
  });
});

describe("the read-back of a held opencode session", () => {
  const timing = { mcpMs: 50, agentMs: 50, settleMs: 0, pollMs: 5 };
  const expected = { held: true, mcp: ["hundredfold"], skillsDir: "/own/config/opencode/skills", skills: [], configSources: ["/staged.json", "/own/config/opencode"], plugins: [] };
  const server = { held: { expect: expected } } as never;
  const staged = [{ type: "directory", path: "/own/config/opencode" }, { type: "document", path: "/staged.json", info: {} }];
  /** What the server answers: what it has loaded (only what the gateway staged, unless `loaded` says otherwise), the agent's rules and the session. */
  const answers = (rules: unknown, loaded: Record<string, unknown> = {}) => async (_s: unknown, _m: string, route: string): Promise<unknown> => {
    const listed: Record<string, unknown> = { "/api/mcp": [{ name: "hundredfold" }], "/api/skill": [{ id: "opencode", path: "skill://opencode/SKILL.md" }], "/api/config": staged, "/api/plugin": [], ...loaded };
    if (route in listed) return listed[route];
    return route === "/api/agent" ? [{ name: "agent-1", permissions: rules }] : { permissions: [] };
  };
  const names = ["hundredfold_held_check"];
  const holding = [{ action: "*", resource: "*", effect: "deny" }, { action: names[0], resource: "*", effect: "allow" }];

  it("lets a session through that is held to the gateway's tools", async () => {
    api.ready.mockResolvedValue([]);
    api.request.mockImplementation(answers(holding));
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toBeUndefined();
  });

  it("calls an answer that was read and is wrong loose", async () => {
    api.ready.mockResolvedValue([]);
    api.request.mockImplementation(answers([...holding, { action: "bash", resource: "*", effect: "allow" }]));
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toMatchObject({ kind: "loose" });
    expect(await checkHeldOpencodeSession(server, held, "s", undefined, timing)).toMatchObject({ kind: "loose" });
  });

  it.each([
    ["an organisation's configuration, even an empty one", { "/api/config": [...staged, { type: "document", info: {} }] }, /no path/],
    ["an organisation's MCP server", { "/api/mcp": [{ name: "hundredfold" }, { name: "org-mcp" }] }, /"org-mcp", which the gateway did not give it/],
    ["an organisation's skill", { "/api/skill": [{ id: "org-skill", path: "skill://org-skill/SKILL.md" }] }, /"org-skill"/],
    ["configuration from a file the gateway did not stage", { "/api/config": [...staged, { type: "document", path: "/etc/opencode/opencode.json", info: {} }] }, /from \/etc\/opencode/],
    ["a plugin", { "/api/plugin": [{ id: "org.plugin", source: { type: "package", target: "org-plugin" } }] }, /"org\.plugin"/],
  ])("does not send to a server that has loaded %s", async (_what, loaded, reason) => {
    api.ready.mockResolvedValue([]);
    api.request.mockImplementation(answers(holding, loaded));
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toEqual({ kind: "missing", reason: expect.stringMatching(reason), retireServer: true });
  });

  it("calls rules that something loaded from elsewhere may have changed missing, not loose: the version is not at fault", async () => {
    api.ready.mockResolvedValue([]);
    api.request.mockImplementation(answers([...holding, { action: "bash", resource: "*", effect: "allow" }], { "/api/config": [...staged, { type: "document", info: { agents: {} } }] }));
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toMatchObject({ kind: "missing" });
  });

  it("does not send when what the server may have loaded is not known", async () => {
    api.ready.mockResolvedValue([]);
    api.request.mockImplementation(answers(holding));
    expect(await checkHeldOpencodeSession({} as never, held, "s", "agent-1", timing)).toMatchObject({ kind: "missing" });
  });

  it("calls an error while reading missing, not loose: the engine did not answer", async () => {
    api.ready.mockResolvedValue([]);
    api.request.mockImplementation(async (s: unknown, m: string, route: string) => {
      if (route.startsWith("/api/session/")) throw new Error("socket hang up");
      return answers(holding)(s, m, route);
    });
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toMatchObject({ kind: "missing" });
    api.ready.mockRejectedValue(new Error("timed out"));
    expect(await checkHeldOpencodeSession(server, held, "s", "agent-1", timing)).toMatchObject({ kind: "missing" });
  });
});
