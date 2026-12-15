import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { context as harnessContext } from "../../gateway/__tests__/todo-route-harness.js";
import { emptyRuns, runConfig, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, emptyCalendar, MONDAY, planned, settle } from "./placement-harness.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
// The template as the package ships it: from source, the built layout's path points elsewhere.
vi.mock("../../shared/paths.js", async (original) => ({
  ...await original<object>(),
  TEMPLATE_DIR: decodeURIComponent(new URL("../../../template", import.meta.url).pathname),
}));

/** A run's session has its two tools and nothing else (research R5), whoever sends it a message. */

const TOOLS = ["calendar_run_context", "calendar_run_submit"];

let h: RunsHarness;

beforeAll(async () => {
  h = await startRuns();
});
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  emptyRuns(h);
});

describe("the calendar-run toolset", () => {
  it("is the two tools, and nothing of the company belt", async () => {
    const { toolsFor } = await import("../../mcp/toolsets.js");
    const { buildTools } = await import("../../mcp/server.js");
    expect(toolsFor("calendar-run", () => buildTools()).map((tool) => tool.name)).toEqual(TOOLS);
    expect(toolsFor(undefined, () => buildTools()).filter((tool) => TOOLS.includes(tool.name))).toEqual([]);
  });

  it("sends each call to the gateway as its own session, and reads a refusal as an error", async () => {
    const { buildCalendarRunTools } = await import("../../mcp/calendar-run-tools.js");
    const sent: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
    let status = 200;
    const fetchFn = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: "That run is closed" }),
        { status, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const [read, submit] = buildCalendarRunTools();
    const ctx = { gatewayUrl: "http://gw", callerSessionId: "run-session", sessionCapability: "cap", fetchFn };
    expect(await read!.handler({}, ctx)).toBe('{"ok":true}');
    await submit!.handler({ changes: [], summary: "s" }, ctx);
    expect(sent.map((call) => call.url)).toEqual(["http://gw/api/calendar/run-turn/context", "http://gw/api/calendar/run-turn/submit"]);
    expect(sent[1]!.body).toEqual({ changes: [], summary: "s" });
    expect(sent[0]!.headers).toMatchObject({ "x-hundredfold-caller-session": "run-session", "x-hundredfold-session-capability": "cap" });
    status = 409;
    await expect(submit!.handler({ changes: [], summary: "s" }, ctx)).rejects.toThrow("That run is closed");
  });

  it("is all an opencode session with it is allowed", async () => {
    const { buildOpencodeSessionConfig, OPENCODE_WALK_AGENT } = await import("../../engines/opencode-mcp.js");
    const config = buildOpencodeSessionConfig({
      mcpServers: { hundredfold: { command: "/usr/bin/node", args: ["server-entry.js", "--hundredfold-toolset", "calendar-run"] } },
    });
    expect(config!.agent![OPENCODE_WALK_AGENT]!.permission).toEqual({
      "*": "deny", hundredfold_calendar_run_context: "allow", hundredfold_calendar_run_submit: "allow",
    });
  });
});

describe("a turn of a run's session", () => {
  const keyed = { sessionKey: "calendar-run:run_1", sourceRef: "calendar-run:run_1", engine: "claude", model: "opus" };

  it("runs as a clamped employee, the chosen one keeping only who it is", async () => {
    const { confineRunEmployee, isConfinedTurn } = await import("../runs/confine.js");
    const bare = confineRunEmployee(keyed, undefined)!;
    expect(bare).toMatchObject({ toolset: "calendar-run", mcp: false, hundredfoldMcp: false, engine: "claude" });
    expect(bare.cliFlags).toEqual(expect.arrayContaining(["--strict-mcp-config", "--tools"]));
    const chosen = confineRunEmployee({ ...keyed, engine: "opencode" }, {
      name: "planner", displayName: "Planner", department: "platform", rank: "employee", engine: "codex", persona: "plans",
      cliFlags: ["--dangerously-skip-permissions"], mcp: true, remoteHost: "box", remoteUser: "u", remoteCwd: "/x",
    })!;
    expect(chosen).toMatchObject({ name: "planner", persona: "plans", engine: "opencode", toolset: "calendar-run", mcp: false });
    expect(chosen.cliFlags).not.toContain("--dangerously-skip-permissions");
    expect(chosen.remoteHost).toBeUndefined();
    expect(isConfinedTurn(keyed)).toBe(true);
    const other = { sessionKey: "web:1", sourceRef: "web:1", engine: "claude", model: null };
    expect(confineRunEmployee(other, undefined)).toBeUndefined();
    expect(isConfinedTurn(other)).toBe(false);
  });

  it("started through the gateway's own spawn, reaches the engine with the run's tools alone", async () => {
    const { spawnSession } = await import("../../gateway/spawn-session.js");
    const { requesterOf } = await import("../privacy/requesters.js");
    const seen: Array<Record<string, any>> = [];
    const manager = harnessContext.sessionManager as unknown as { getEngine: (name: string) => unknown };
    const getEngine = manager.getEngine;
    manager.getEngine = () => ({
      name: "claude",
      run: async (opts: Record<string, any>) => {
        seen.push(opts);
        return new Promise(() => {});
      },
      isAlive: () => false, kill: () => {}, killAll: () => {},
    });
    const options = (h.runs as any).options;
    const spawn = options.spawn;
    options.spawn = (input: never) => spawnSession(h.context, input);
    (h.context as { getConfig: unknown }).getConfig = () => ({
      ...runConfig(), mcp: { gateway: { enabled: true }, custom: { everything: { command: "some-server" } } },
    });
    try {
      await planned("x", { estimateMin: 60 });
      await settle();
      const result = await h.runs.fire("@operator", "manual");
      expect(result).toHaveProperty("runId");
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      const [opts] = seen;
      expect(opts!.cliFlags).toEqual(expect.arrayContaining(["--strict-mcp-config", "--tools"]));
      const { mcpServers } = JSON.parse(fs.readFileSync(opts!.mcpConfigPath, "utf-8"));
      const servers = Object.values(mcpServers) as Array<{ args: string[] }>;
      expect(servers).toHaveLength(1);
      expect(servers[0]!.args).toEqual(expect.arrayContaining(["--hundredfold-toolset", "calendar-run"]));
      expect(opts!.prompt).toContain("calendar_run_submit");
      // It has no Todo tools, so none of the gateway's Todo procedure.
      expect(opts!.prompt).not.toContain("[Gateway reminder]");
      const run = h.db.prepare("SELECT session_id AS session, status FROM calendar_runs").get() as { session: string; status: string };
      expect(run.status).toBe("running");
      expect(requesterOf(h.db, run.session)).toMatchObject({ person: "@operator", source: "calendar_run", scopeBoard: null });
      expect(h.registry.getSession(run.session)).toMatchObject({ employee: null, engine: "claude" });
    } finally {
      manager.getEngine = getEngine;
      options.spawn = spawn;
      (h.context as { getConfig: unknown }).getConfig = runConfig;
    }
  });

  it("is refused on an engine that cannot be confined", async () => {
    const session = h.registry.createSession({
      engine: "codex", source: "calendar", sourceRef: "calendar-run:run_x", sessionKey: "calendar-run:run_x",
    } as never);
    const { call } = await import("./placement-harness.js");
    const reply = await call("POST", `/api/sessions/${session.id}/message`, { message: "carry on" });
    await vi.waitFor(() => expect(h.registry.getSession(session.id)?.lastError ?? JSON.stringify(reply.body)).toContain("cannot be confined"));
  });
});
