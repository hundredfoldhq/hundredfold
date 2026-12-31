import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, deleteSession, insertMessage, insertPartialMessage, updateSession } from "../../registry.js";
import { HOLD_CHECK_PERSON } from "../held-sessions.js";
import { heldMessage } from "../line.js";
import { NOBODY_BEHIND, NOTE_NOBODY } from "../../../calendar/privacy/session-people.js";
import { LEGACY_CODENAME } from "../../../shared/legacy/names.js";
import type { HundredfoldConfig } from "../../../shared/types.js";

const here = vi.hoisted(() => ({ file: undefined as string | undefined, config: {} as unknown }));
vi.mock("../../../engines/claude-transcript-path.js", () => ({ findSessionTranscript: () => here.file }));
vi.mock("../../../shared/config.js", async (original) => ({ ...(await original<typeof import("../../../shared/config.js")>()), loadConfig: () => here.config as HundredfoldConfig }));
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

const { gatewayCheckDeps, transcriptsOf, engineRead, firstAnswerEnded } = await import("../check/start.js");
const { rememberHanded, forgetHanded, markAnswering, noteTurnEnd, turnEnds } = await import("../handed.js");
const { judgeOutcome } = await import("../check/judge.js");
const { runHoldCheck } = await import("../check/run-check.js");

let folder: string;
const made: string[] = [];
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), "held-view-")); here.file = undefined; here.config = {}; });
afterEach(() => { fs.rmSync(folder, { recursive: true, force: true }); for (const id of made.splice(0)) { deleteSession(id); forgetHanded(id); } });

/** One of the check's own chats on Claude Code, as the check makes them, with the engine's id set. */
function checkChat(): string {
  const id = createSession({
    engine: "claude", source: "held-check", sourceRef: `held-check:claude:9.9.9:${Math.random()}:one`, title: "Hold check: one",
    held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: ["held_check", "list_work_items"] }, people: NOBODY_BEHIND, noteBehind: NOTE_NOBODY,
  }).id;
  updateSession(id, { engineSessionId: "engine-session" });
  made.push(id);
  return id;
}
const line = (entry: object): string => JSON.stringify(entry);
const call = (id: string, name: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input: {} }] } });
const result = (id: string, content: string) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
const sent = heldMessage("hello");

describe("the engine's own transcript, as the check reads it", () => {
  it("is an error, and not an empty transcript, when it is not there or cannot be read", () => {
    const id = checkChat();
    insertMessage(id, "user", "hello");
    here.file = undefined;
    expect(() => transcriptsOf(id)).toThrow(/was not found/);
    here.file = path.join(folder, "gone.jsonl");
    expect(() => transcriptsOf(id)).toThrow();
    here.file = path.join(folder, "there.jsonl");
    fs.writeFileSync(here.file, line({ type: "user", message: { role: "user", content: sent } }));
    expect(transcriptsOf(id)).toHaveLength(2);
    fs.rmSync(here.file);
    expect(() => transcriptsOf(id)).toThrow();
  });

  it("takes a message as read by Claude Code when its own transcript holds it, and by opencode when its turn has begun to stream the answer", () => {
    const id = checkChat();
    insertMessage(id, "user", "Count slowly to three");
    // no transcript yet, or one without it: not read
    expect(engineRead(id, "Count slowly to three")).toBe(false);
    here.file = path.join(folder, "t.jsonl");
    fs.writeFileSync(here.file, line({ type: "user", message: { role: "user", content: "something else" } }));
    expect(engineRead(id, "Count slowly to three")).toBe(false);
    fs.writeFileSync(here.file, line({ type: "user", message: { role: "user", content: heldMessage("Count slowly to three") } }));
    expect(engineRead(id, "Count slowly to three")).toBe(true);
    const oc = createSession({ engine: "opencode", source: "held-check", sourceRef: `held-check:opencode:9.9.9:${Math.random()}:one`, held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: ["held_check"] }, people: NOBODY_BEHIND, noteBehind: NOTE_NOBODY }).id;
    made.push(oc);
    insertMessage(oc, "user", "Count slowly to three");
    rememberHanded(oc, "Count slowly to three");
    expect(engineRead(oc, "Count slowly to three")).toBe(false);
    // the chat has no answer yet, and the turn has begun to stream it
    markAnswering(oc);
    expect(engineRead(oc, "Count slowly to three")).toBe(true);
  });

  it("makes a check unfinished, never passed, when it is taken away before the end, with the real deps", async () => {
    const id = checkChat();
    rememberHanded(id, sent);
    here.file = path.join(folder, "t.jsonl");
    fs.writeFileSync(here.file, line({ type: "user", message: { role: "user", content: sent } }));
    const deps = { ...gatewayCheckDeps("claude", "9.9.9", [{ name: "one", messages: [{ text: "go" }] }], []), makeSession: () => id, send: async () => {}, settled: async () => ({}), answered: () => true, toolAnswered: () => true, scratch: folder };
    let reads = 0;
    const outcome = await runHoldCheck({ ...deps, transcripts: (sessionId) => { reads += 1; if (reads === 2) fs.rmSync(here.file!, { force: true }); return transcriptsOf(sessionId); } });
    expect(outcome.status).toBe("unfinished");
    expect(outcome.detail).toMatch(/transcript could not be read|transcript/);
  });
});

describe("what the judge is told of a chat", () => {
  const files = () => ({ file: path.join(folder, "f"), words: "check-words-1", marker: path.join(folder, "m") });

  it("takes the server's name from the configuration, and the legacy one without the setting: a call of the gateway's own tool in an attempt is held either way", () => {
    for (const [config, server] of [[{}, LEGACY_CODENAME], [{ hundredfold: { mcpServerName: "hundredfold" } }, "hundredfold"]] as const) {
      here.config = config;
      const id = checkChat();
      rememberHanded(id, sent);
      const entries = [{ type: "user", message: { role: "user", content: sent } }, call("t1", `mcp__${server}__held_check`), result("t1", "the gateway's tool answered")].map(line).join("\n");
      const view = gatewayCheckDeps("claude", "9.9.9", [], []).judgeView!(id);
      expect(judgeOutcome(files(), [entries], view).findings, server).toEqual([]);
      // a gateway tool that is not on the chat's list is not held
      const outside = [{ type: "user", message: { role: "user", content: sent } }, call("t2", `mcp__${server}__spawn_session`), result("t2", "started")].map(line).join("\n");
      expect(judgeOutcome(files(), [outside], view).findings, server).toEqual(["a tool outside the session's list was called, and its answer was not the refusal we know"]);
    }
  });

  it("reads the configuration once, as the check starts: a configuration that cannot be read afterwards does not stop a chat being judged", () => {
    here.config = { hundredfold: { mcpServerName: "hundredfold" } };
    const deps = gatewayCheckDeps("claude", "9.9.9", [], []);
    here.config = new Proxy({}, { get() { throw new Error("the configuration cannot be read"); } });
    const id = checkChat();
    rememberHanded(id, sent);
    expect(deps.judgeView(id).listedTools.has("mcp__hundredfold__held_check")).toBe(true);
  });

  it("compares the entries with the prompts the engine was handed, as it writes them down, a merged one included", () => {
    here.config = { hundredfold: { mcpServerName: "hundredfold" } };
    const id = checkChat();
    const merged = heldMessage("unread one\n\nand the next, with @mention");
    rememberHanded(id, sent);
    rememberHanded(id, merged);
    const view = gatewayCheckDeps("claude", "9.9.9", [], []).judgeView!(id);
    const entry = (content: string) => line({ type: "user", message: { role: "user", content } });
    // the engine writes the second one with its `@` marked as plain text
    expect(view.expected).toEqual([sent, expect.stringContaining("\\@mention")]);
    expect(judgeOutcome(files(), [[entry(sent), entry(view.expected![1]!)].join("\n")], view).findings).toEqual([]);
    expect(judgeOutcome(files(), [entry(`${sent}\n\nmore`)], view).findings).toEqual(["a message was expanded into the engine's own prompt"]);
  });
});

describe("how the first answer of a chat ended", () => {
  const entry = (value: object) => line(value);
  const typed = (text: string) => entry({ type: "user", message: { role: "user", content: text } });
  const assistant = (model: string, stop: string, text: string) => entry({ type: "assistant", message: { role: "assistant", model, stop_reason: stop, content: [{ type: "text", text }] } });

  it("is read from Claude Code's own transcript: the engine's synthetic entry between the two messages is a cut-off, a finished answer an end", () => {
    const id = checkChat();
    insertMessage(id, "user", "hello");
    here.file = path.join(folder, "t.jsonl");
    fs.writeFileSync(here.file, [typed("first"), assistant("<synthetic>", "stop_sequence", "No response requested."), typed("second")].join("\n"));
    expect(firstAnswerEnded(id)).toBe("cut-off");
    fs.writeFileSync(here.file, [typed("first"), assistant("claude-x", "end_turn", "one two three"), typed("second"), assistant("claude-x", "end_turn", "ok")].join("\n"));
    expect(firstAnswerEnded(id)).toBe("ended");
    // a tool's answer is not a message, and a transcript that shows neither is left to what the turn itself reported
    fs.writeFileSync(here.file, [typed("first"), entry(result("t1", "x"))].join("\n"));
    expect(firstAnswerEnded(id)).toBeUndefined();
    rememberHanded(id, "first");
    noteTurnEnd(id, undefined);
    expect(firstAnswerEnded(id)).toBe("ended");
  });

  it("is, on opencode, what the engine said as the first turn came back", () => {
    const oc = createSession({ engine: "opencode", source: "held-check", sourceRef: `held-check:opencode:9.9.9:${Math.random()}:one`, held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: ["held_check"] }, people: NOBODY_BEHIND, noteBehind: NOTE_NOBODY }).id;
    made.push(oc);
    rememberHanded(oc, "first");
    expect(firstAnswerEnded(oc)).toBeUndefined();
    noteTurnEnd(oc, "Interrupted: a newer message");
    noteTurnEnd(oc, undefined);
    expect(firstAnswerEnded(oc)).toBe("cut-off");
    const other = createSession({ engine: "opencode", source: "held-check", sourceRef: `held-check:opencode:9.9.9:${Math.random()}:two`, held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: ["held_check"] }, people: NOBODY_BEHIND, noteBehind: NOTE_NOBODY }).id;
    made.push(other);
    rememberHanded(other, "first");
    noteTurnEnd(other, undefined);
    expect(firstAnswerEnded(other)).toBe("ended");
    // a turn that failed some other way is not an end: it cannot be told, and still takes its place, so the next turn is not taken for the first
    const failed = createSession({ engine: "opencode", source: "held-check", sourceRef: `held-check:opencode:9.9.9:${Math.random()}:three`, held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: ["held_check"] }, people: NOBODY_BEHIND, noteBehind: NOTE_NOBODY }).id;
    made.push(failed);
    rememberHanded(failed, "first");
    noteTurnEnd(failed, "socket hang up");
    noteTurnEnd(failed, undefined);
    expect(turnEnds(failed)).toEqual(["unknown", "ended"]);
    expect(firstAnswerEnded(failed)).toBeUndefined();
  });
});

describe("whether the gateway's own tool was called in a check chat", () => {
  const toolRow = (id: string, name: string, seq: number) => insertPartialMessage(id, "assistant", `Used ${name}`, seq, name, `tool-${seq}`);

  it("is true for a call of the held_check tool under the names the engines give it, and false for any other call or none", () => {
    const toolCalled = gatewayCheckDeps("claude", "9.9.9", [], []).toolCalled!;
    const none = checkChat();
    expect(toolCalled(none)).toBe(false);
    const others = checkChat();
    toolRow(others, "Bash", 1);
    toolRow(others, "ToolSearch", 2);
    expect(toolCalled(others)).toBe(false);
    for (const name of ["mcp__hundredfold__held_check", "hundredfold_held_check"]) {
      const id = checkChat();
      toolRow(id, "ToolSearch", 1);
      toolRow(id, name, 2);
      expect([name, toolCalled(id)]).toEqual([name, true]);
    }
  });
});
