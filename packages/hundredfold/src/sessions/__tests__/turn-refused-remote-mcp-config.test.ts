import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Employee, Engine, HundredfoldConfig, Session } from "../../shared/types.js";
import type { TurnSurface } from "../turn/types.js";

/**
 * An MCP config can hold server keys, so a turn that never starts a process
 * must leave none on the gateway, and must not touch the one a running local
 * process of the session was started with.
 */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));
vi.mock("../availability-registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../availability-registry.js")>()),
  engineInstalledWhereRun: () => true,
}));
vi.mock("../claude-auth-watch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude-auth-watch.js")>()),
  refuseClaudeLaunch: () => undefined,
}));
vi.mock("../../engines/remote-stage.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../engines/remote-stage.js")>()),
  ensureRemoteReady: vi.fn(async () => ({ ready: false, reason: "build-box is not reachable" })),
}));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-refused-remote-mcp-"));
process.env.HUNDREDFOLD_HOME = tmp;
const reg = await import("../registry.js");
const { runTurn } = await import("../turn/runner.js");
const { resolveEngineRunMcp } = await import("../engine-run-mcp.js");
const { writeMcpConfigFile } = await import("../../mcp/resolver.js");

const config = {
  gateway: {},
  engines: { default: "claude", claude: { model: "opus" } },
  sessions: {},
  remote: { root: "/srv/agents", mount: "/mnt/hundredfold-home" },
  mcp: { custom: { tickets: { command: "tickets-server", env: { TICKETS_API_KEY: "test-key" } } } },
} as unknown as HundredfoldConfig;

const employee = {
  name: "builder", displayName: "Builder", department: "ops", rank: "employee", engine: "claude", persona: "p",
  remoteHost: "build-box", remoteUser: "builder", remoteCwd: "/srv/agents/proj",
} as Employee;

const surface: TurnSurface = { started: async () => {}, delta: () => {}, notice: async () => {}, reply: async () => {}, waiting: async () => {}, settled: async () => {} };

const configPath = (sessionId: string) => path.join(tmp, "tmp", "mcp", sessionId, "config.json");
const newSession = () => reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, model: "opus" });

/** Run one turn of `session` against the unreachable host, and return the session it left. */
async function refusedTurn(session: Session): Promise<Session> {
  reg.insertMessage(session.id, "user", "hello");
  const attempt = reg.beginSessionAttempt(session.id)!;
  const run = vi.fn<Engine["run"]>();
  await runTurn({
    session: reg.getSession(session.id)!, attemptToken: attempt.attemptToken!, prompt: "hello", attachments: [], config, employee,
    engines: new Map([["claude", { name: "claude", run }]]), gatewayBootId: "test-boot", connectorNames: [], channel: "web", user: "operator",
  }, surface);
  expect(run).not.toHaveBeenCalled();
  return reg.getSession(session.id)!;
}

beforeEach(async () => {
  const db = (await import("../../shared/db.js")).initDb();
  db.exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
});

describe("a turn refused because its host is unavailable", () => {
  it("leaves no MCP config on the gateway", async () => {
    const session = newSession();

    const after = await refusedTurn(session);

    expect(after.lastError).toContain("Remote host unavailable");
    expect(fs.existsSync(configPath(session.id))).toBe(false);
  });

  it("keeps the config a warm local process of the session was started with", async () => {
    // The agent ran on this machine when that process started, and has been moved to a host since.
    const session = newSession();
    const started = writeMcpConfigFile({ mcpServers: { earlier: { command: "earlier-server" } } }, session.id);
    const before = fs.readFileSync(started, "utf-8");

    const after = await refusedTurn(session);

    expect(after.lastError).toContain("Remote host unavailable");
    expect(fs.readFileSync(configPath(session.id), "utf-8")).toBe(before);
  });
});

describe("resolving a turn's MCP servers", () => {
  it("writes nothing to disk, so no other path to a turn can leave a config behind", () => {
    const session = newSession();

    const { resolvedMcp } = resolveEngineRunMcp({ config, engine: "claude", sessionId: session.id });

    expect(Object.keys(resolvedMcp!.mcpServers)).toContain("tickets");
    expect(fs.existsSync(path.dirname(configPath(session.id)))).toBe(false);
  });
});
