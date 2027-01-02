import { PassThrough } from "node:stream";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createUser } from "../../../accounts/users.js";
import { buildOpencodeSessionConfig } from "../../../engines/opencode-mcp.js";
import { MCP_TOOLSET_ARG } from "../../../mcp/identity.js";
import { runHundredfoldMcpServer } from "../../../mcp/server.js";
import { HELD_TOOLS_ENV } from "../../../mcp/toolsets.js";
import { initDb } from "../../../shared/db.js";
import type { EngineResult, EngineRunOpts, HundredfoldConfig, McpServerStdioConfig } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { createSession, deleteSession } from "../../registry.js";
import { timedEngine } from "../../run-timed.js";
import { resolveEngineRunMcp } from "../../engine-run-mcp.js";
import { checkHeldClaudeRequest } from "../claude-check.js";
import { removeHeldFolders } from "../folder.js";
import { getHold } from "../held-sessions.js";
import { allowMember } from "../member-allowance.js";
import { claudeToolNames, heldToolNames, opencodeToolNames } from "../tools.js";
import { heldTurnGate } from "../turn-gate.js";
import { readGate, writeGate } from "../version-gate.js";
import { MAIN_AGENT_SENTINEL } from "../../../engines/main-agent-sentinel.js";

/** A held session keeps the tools it was made with, through the tool server, the engine's checks and the turns it takes. */

vi.mock("../../../engines/engine-version.js", () => ({ readEngineVersion: () => "2.1.348" }));
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../../shared/config.js", async (original) => ({ ...await original<object>(), loadConfig: () => ({ engines: { claude: {} }, mcp: {} }) }));

const config = { engines: { claude: {} }, mcp: {} } as unknown as HundredfoldConfig;
/** Added to the chat toolset since a chat of the older list was made. */
const ADDED = ["list_notes", "read_note", "create_note", "update_note"];
const made: string[] = [];

const member = () => {
  const person = memberIdentity(createUser(initDb(), { email: `kept-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);
  allowMember(initDb(), person, { limitUsd: 100, engines: ["claude"], models: ["sonnet"], account: null }, "@operator");
  return person;
};
const chat = (tools: string[], toolset: "held-chat" | "calendar-run" = "held-chat") => {
  const created = createSession({ engine: "claude", model: "sonnet", source: "web", sourceRef: `kept-${Math.random()}`, held: { person: member(), toolset, tools } });
  made.push(created.id);
  return created;
};

/** The server a turn of this session is given. */
function serverOf(sessionId: string, toolset: "held-chat" | "calendar-run" = "held-chat"): McpServerStdioConfig {
  const employee = { name: "aide", toolset, mcp: false } as never;
  const { resolvedMcp } = resolveEngineRunMcp({ config, employee, engine: "claude", sessionId });
  return Object.values(resolvedMcp!.mcpServers)[0] as McpServerStdioConfig;
}

/** The tools that server really lists, started as the engine starts it. */
async function listedBy(server: McpServerStdioConfig): Promise<string[]> {
  const toolset = server.args![server.args!.indexOf(MCP_TOOLSET_ARG) + 1]!;
  const held = server.env![HELD_TOOLS_ENV];
  vi.stubEnv(HELD_TOOLS_ENV, held!);
  const input = new PassThrough();
  const output = new PassThrough();
  const answered = new Promise<string>((resolve) => output.once("data", (line: Buffer) => resolve(line.toString("utf-8"))));
  runHundredfoldMcpServer({ toolset, input, output, gatewayUrl: "http://127.0.0.1:1", token: "none" });
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
  const { result } = JSON.parse(await answered) as { result: { tools: Array<{ name: string }> } };
  input.end();
  vi.unstubAllEnvs();
  return result.tools.map((tool) => tool.name);
}

/** What Claude Code sends for a server that lists these. */
const request = (tools: readonly string[]) =>
  Buffer.from(JSON.stringify({ system: MAIN_AGENT_SENTINEL, tools: claudeToolNames(tools).map((name) => ({ name })) }));

/** An engine that asks the session's own server for its tools and puts its request to the check Claude's requests go through. */
const engine = {
  name: "claude",
  run: async (opts: EngineRunOpts): Promise<EngineResult> => {
    const verdict = checkHeldClaudeRequest("/v1/messages", request(await listedBy(serverOf(opts.sessionId!))), claudeToolNames(opts.held!.tools));
    return verdict.ok
      ? { sessionId: "e", result: "answered" }
      : { sessionId: "e", result: "", error: "refused", held: { kind: verdict.kind, reason: verdict.reason, engine: "claude", version: "2.1.348" } };
  },
};
const message = (sessionId: string) => timedEngine(engine).run({ prompt: "hello", cwd: "/tmp", sessionId });

describe("the tools a held session keeps", () => {
  let older: string[];
  beforeAll(() => {
    older = heldToolNames("held-chat").filter((name) => !ADDED.includes(name));
    expect(heldToolNames("held-chat")).toEqual(expect.arrayContaining(ADDED));
    writeGate("claude", "2.1.348", "passed");
  });
  afterEach(() => { for (const id of made.splice(0)) { deleteSession(id); removeHeldFolders(id); } });

  it("are those its row names: the server lists no other, and the row stays as it was made", async () => {
    const old = chat(older);
    expect(await listedBy(serverOf(old.id))).toEqual(older);
    const turn = heldTurnGate(old, undefined, config);
    expect(turn).toMatchObject({ ok: true, turn: { tools: older } });
    expect(checkHeldClaudeRequest("/v1/messages", request(older), claudeToolNames(older))).toEqual({ ok: true });
    expect(getHold(old.id)!.tools).toEqual(older);
    expect(await listedBy(serverOf(chat(heldToolNames("held-chat")).id))).toEqual(heldToolNames("held-chat"));
  });

  it("answers an older chat's next message, leaves it open and its version passed, and another member's chat starts", async () => {
    const old = chat(older);
    expect(await message(old.id)).toMatchObject({ result: "answered" });
    expect(getHold(old.id)).toMatchObject({ closedAt: null, tools: older });
    expect(readGate("claude", "2.1.348").status).toBe("passed");
    expect(await message(chat(heldToolNames("held-chat")).id)).toMatchObject({ result: "answered" });
  });

  it("go on without one the gateway no longer has", async () => {
    const kept = chat([...older, "a_tool_taken_away"]);
    expect(await listedBy(serverOf(kept.id))).toEqual(older);
    expect(heldTurnGate(kept, undefined, config)).toMatchObject({ ok: true, turn: { tools: older } });
    expect(await message(kept.id)).toMatchObject({ result: "answered" });
    expect(getHold(kept.id)!.closedAt).toBeNull();
  });

  it("are kept by a scheduler run too", async () => {
    const fewer = heldToolNames("calendar-run").slice(0, -1);
    const run = chat(fewer, "calendar-run");
    expect(await listedBy(serverOf(run.id, "calendar-run"))).toEqual(fewer);
  });

  it("are all that opencode's agent is allowed", () => {
    const old = chat(older);
    const written = buildOpencodeSessionConfig({ mcpServers: { hundredfold: serverOf(old.id) } })!;
    const permission = Object.values(written.agent!)[0]!.permission;
    expect(Object.keys(permission).filter((name) => permission[name] === "allow").sort()).toEqual(opencodeToolNames(older).sort());
  });
});
