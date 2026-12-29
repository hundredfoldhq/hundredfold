import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HundredfoldConfig, StreamDelta } from "../../shared/types.js";

/**
 * The text an engine builds from a tool call (its summary line, a short input, an excerpt of its output) and
 * what is kept of a background task hold no secret, in the live event or in the database.
 */

// Isolate the DB: HUNDREDFOLD_HOME must be set before importing the registry.
process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-redact-lines-"));
const registry = await import("../../sessions/registry.js");
const { createWebTurnSurface } = await import("../web-turn-surface.js");
const { createPartialStreamWriter } = await import("../../sessions/partial-stream.js");
const { OpencodeTurn } = await import("../../engines/opencode-turn.js");
const { mapSessionUpdate } = await import("../../engines/hermes-protocol.js");
const { toolUseDelta, toolResultDelta } = await import("../../engines/musecode-turn-text.js");
const { parseGrokJsonLine } = await import("../../engines/grok.js");
const { launchedBackgroundTask } = await import("../../engines/background-tasks.js");
const { monitorEventNotices } = await import("../../engines/task-notifications.js");
const { backgroundedByPostToolUse } = await import("../../engines/claude-soft-interrupt.js");
const { V2ForegroundTools } = await import("../../engines/opencode-v2-events.js");
const { CodexEngine } = await import("../../engines/codex.js");
const { redactedStart } = await import("../../shared/tool-detail.js");

const COMMAND = "mysql --password zz1secret";

/** A URL's password, placed so that a cut at `max` falls before the `@` that says it is one. */
function cutBeforeAt(max: number): string {
  const head = "postgres://admin:zz1secret";
  return `${"x".repeat(max - head.length - 1)} ${head}@db.invalid/app`;
}

let sessions = 0;

function liveSession() {
  sessions += 1;
  const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:redact-${sessions}` });
  const emitted: unknown[] = [];
  const surface = createWebTurnSurface({
    sessionId: session.id,
    emit: ((_event: string, payload: unknown) => { emitted.push(payload); }) as never,
    connectors: new Map(),
    getConfig: () => ({}) as HundredfoldConfig,
  });
  return { id: session.id, emitted, surface, writer: createPartialStreamWriter(session.id, "attempt") };
}

/** Sends deltas the way a turn does: stored first, and what the store hands back goes out. */
function stream(deltas: StreamDelta[]) {
  const live = liveSession();
  for (const delta of deltas) live.surface.delta(live.writer.persist(delta));
  live.writer.finish();
  return { live: JSON.stringify(live.emitted), stored: JSON.stringify(registry.getMessages(live.id)) };
}

function opencodeDeltas(state: Record<string, unknown>, tool?: string): StreamDelta[] {
  const deltas: StreamDelta[] = [];
  const part = { type: "tool", callID: "call-1", ...(tool ? { tool } : {}), state };
  new OpencodeTurn("").readLine(JSON.stringify({ type: "tool_use", sessionID: "ses_1", part }), (delta) => deltas.push(delta));
  return deltas;
}

describe("an OpenCode call's summary line", () => {
  it("holds no secret in the live event or the stored row", () => {
    const { live, stored } = stream(opencodeDeltas({ status: "running", input: { command: COMMAND } }, "bash"));
    expect(live).toContain("bash: mysql --password [REDACTED]");
    expect(live).not.toContain("zz1secret");
    expect(stored).not.toContain("zz1secret");
  });

  it("holds none where the line stands for the call's name", () => {
    const { live, stored } = stream(opencodeDeltas({ status: "running", input: { command: COMMAND } }));
    expect(live).not.toContain("zz1secret");
    expect(stored).not.toContain("zz1secret");
  });

  it("has an excerpt of the output redacted before it is cut", () => {
    const { live } = stream(opencodeDeltas({ status: "completed", input: {}, output: cutBeforeAt(500) }, "bash"));
    expect(live).not.toContain("zz1secret");
  });
});

describe("a tool delta that reaches the live view without the store, as on a retry", () => {
  it("holds no secret", () => {
    const { emitted, surface } = liveSession();
    surface.delta({ type: "tool_use", content: `Running: ${COMMAND}`, toolName: "command_execution" });
    surface.delta({ type: "tool_result", content: `${COMMAND} (exit 0): done` });
    expect(JSON.stringify(emitted)).not.toContain("zz1secret");
  });

  it("leaves the answer's text as written", () => {
    const { emitted, surface } = liveSession();
    surface.delta({ type: "text", content: COMMAND });
    expect(JSON.stringify(emitted)).toContain(COMMAND);
  });
});

describe("redacting the start of a long text", () => {
  // A long secret redacts to a few characters, which draws what follows towards the start.
  it("keeps nothing parted from what names it, however much the redaction before it shortens the text", () => {
    // Longer than the step, so whatever length is read, one of these has its end inside this password.
    const url = `postgres://admin:${"zz1secret".repeat(60)}`;
    for (let edge = 8_300; edge <= 17_800; edge += 500) {
      const head = `tool --password ${"q".repeat(edge - 800)} `;
      const text = `${head}${"x".repeat(edge - head.length - url.length - 1)} ${url}@db.invalid/app`;
      expect(redactedStart(text, 500), `@ at ${edge}`).not.toContain("zz1secret");
    }
  });

  it("marks an excerpt it had to shorten", () => {
    expect(redactedStart(`out: ok\n--password ${"q".repeat(20_000)}\ndone`, 500)).toBe("…");
  });

  it("still gives the whole length where little is hidden", () => {
    expect(redactedStart(`tool --password zz1secret ${"word ".repeat(10_000)}`, 500)).toHaveLength(500);
  });
});

describe("the description of work a voice call names", () => {
  it("is redacted for a command Claude Code moved to the background", () => {
    const moved = backgroundedByPostToolUse({
      hook_event_name: "PostToolUse", tool_input: { command: COMMAND }, tool_response: { backgroundTaskId: "b1" },
    });
    expect(moved?.description).toBe("mysql --password [REDACTED]");
  });

  it("is redacted for a tool OpenCode 2 is running", () => {
    const tools = new V2ForegroundTools();
    tools.onEvent({ type: "session.tool.called", created: 0, data: { sessionID: "ses_1", id: "c1", input: { command: cutBeforeAt(200) } } }, 1);
    expect(tools.oldest()?.description).not.toContain("zz1secret");
  });
});

describe("what an engine cuts short", () => {
  it("is redacted first for a Codex command's output", () => {
    const engine = new CodexEngine() as unknown as { processJsonlLine: (line: string) => { delta: StreamDelta } };
    const item = { type: "command_execution", command: "true", exit_code: 0, aggregated_output: cutBeforeAt(500) };
    const { delta } = engine.processJsonlLine(JSON.stringify({ type: "item.completed", item }));
    expect(delta.content).not.toContain("zz1secret");
  });

  it("is redacted first for a Hermes call's input, and its title is redacted too", () => {
    const { deltas } = mapSessionUpdate({
      sessionUpdate: "tool_call", toolCallId: "t1", title: `terminal: ${COMMAND}`, rawInput: { command: cutBeforeAt(188) },
    });
    const { live, stored } = stream(deltas);
    expect(live).not.toContain("zz1secret");
    expect(stored).not.toContain("zz1secret");
  });

  it("is redacted first for Muse's input and output", () => {
    const entry = { name: "shell", args: cutBeforeAt(200) } as Parameters<typeof toolUseDelta>[0];
    const use = toolUseDelta(entry, "t1");
    const result = toolResultDelta(entry, "t1", { visibleOutput: cutBeforeAt(500) }, "completed");
    expect(`${use.input}${result.content}`).not.toContain("zz1secret");
  });

  it("has Muse's input read by its keys too", () => {
    for (const args of [{ auth: { user: "u", value: "zz1secret" } }, { headers: { Authorization: "zz1secret" } }, { clientSecretValue: "zz1secret" }]) {
      const use = toolUseDelta({ name: "fetch", args: JSON.stringify(args) } as Parameters<typeof toolUseDelta>[0], "t1");
      expect(use.input).toContain("[REDACTED]");
      expect(use.input).not.toContain("zz1secret");
    }
  });

  it("is redacted first for Grok's input and output", () => {
    const call = parseGrokJsonLine(JSON.stringify({
      method: "session/update",
      params: { update: { sessionUpdate: "tool_call", toolCallId: "t1", rawInput: { command: cutBeforeAt(186) } } },
    }));
    const done = parseGrokJsonLine(JSON.stringify({
      method: "session/update",
      params: { update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: cutBeforeAt(499) } },
    }));
    const deltas = [...call?.deltas ?? [], ...done?.deltas ?? []];
    expect(deltas.map((d) => d.type)).toEqual(["tool_use", "tool_result"]);
    expect(JSON.stringify(deltas)).not.toContain("zz1secret");
  });
});

describe("a background task's record", () => {
  const launch = (tool_name: string, tool_input: Record<string, unknown>, tool_response: Record<string, unknown>) =>
    launchedBackgroundTask({ hook_event_name: "PostToolUse", tool_name, tool_input, tool_response }, 0);

  it("holds no secret in the command or the description", () => {
    const task = launch("Bash", { command: COMMAND, description: `Run ${COMMAND}`, run_in_background: true }, { backgroundTaskId: "b1" });
    expect(task).toMatchObject({ command: "mysql --password [REDACTED]", description: "Run mysql --password [REDACTED]" });
  });

  it("is redacted before the command is cut", () => {
    const task = launch("Bash", { command: cutBeforeAt(500), run_in_background: true }, { backgroundTaskId: "b1" });
    expect(task?.command).not.toContain("zz1secret");
  });

  it("holds no secret in the address a Monitor watches", () => {
    const task = launch("Monitor", { ws: { url: "wss://admin:zz1secret@db.invalid/feed" } }, { taskId: "m1" });
    expect(task?.command).not.toContain("zz1secret");
  });

  it("is told a Monitor's line redacted before it is cut", () => {
    const [notice] = monitorEventNotices(`<task-notification><task-id>m1</task-id><event>${cutBeforeAt(300)}</event></task-notification>`);
    expect(notice.line).not.toContain("zz1secret");
  });
});

describe("a tool's name that looks like a token", () => {
  it.each(["api_search_users", "hf-mcp-server_hub_repo_search", "mcp__rest-api-client__list_users", "mcp__sk-tools-server__run"])("stays in the live event and the stored row: %s", (toolName) => {
    for (const content of [`Using ${toolName}`, toolName, `Running ${toolName}`, `${toolName}: mysql --password zz1secret`]) {
      const { live, stored } = stream([{ type: "tool_use", content, toolName, toolId: "call-1" }]);
      expect(live).toContain(`"toolName":"${toolName}"`);
      expect(live).toContain(content.split(" zz1secret")[0]);
      expect(stored).toContain(`"toolCall":"${toolName}"`);
      expect(live + stored).not.toContain("zz1secret");
    }
  });

  it("is redacted where a command line stands for it, or a token in what follows it", () => {
    const token = `ghp_${"a".repeat(36)}`;
    const { live, stored } = stream([
      { type: "tool_use", content: `Using ${COMMAND}`, toolName: COMMAND, toolId: "call-1" },
      { type: "tool_use", content: `api_search_users: ${token}`, toolName: "api_search_users", toolId: "call-2" },
    ]);
    expect(live + stored).not.toContain("zz1secret");
    expect(live + stored).not.toContain(token);
  });
});

describe("a Monitor's last line", () => {
  const lineOf = (event: string) => monitorEventNotices(`<task-notification><task-id>m1</task-id><event>${event}</event></task-notification>`)[0].line;

  it.each(["mysql --password \\\n  zz1secret", "-----BEGIN PRIVATE KEY-----\nzz1secret", 'tool --db-password "one\nzz1secret"'])("holds no secret that a line before it tells of: %j", (event) => {
    expect(lineOf(event)).not.toContain("zz1secret");
    expect(lineOf(event)).toContain("[REDACTED");
  });

  it("is still told as a timeout after a line that would hide it", () => {
    const notice = "[Monitor expired after 600000ms]";
    for (const before of ["-----BEGIN PRIVATE KEY-----\nzz1secret", 'tool --db-password "one', "mysql --password \\"]) {
      const event = `${before}\n${notice}`;
      expect(monitorEventNotices(`<task-notification><task-id>m1</task-id><event>${event}</event></task-notification>`)).toEqual([{ taskId: "m1", line: notice, expired: true }]);
    }
  });

  it("is still the last line that is not empty", () => {
    expect(lineOf("one\n  two  \n\n")).toBe("two");
    expect(lineOf("\n \n")).toBeNull();
  });
});
