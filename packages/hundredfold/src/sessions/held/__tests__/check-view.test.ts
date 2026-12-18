import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, deleteSession, insertMessage, updateSession } from "../../registry.js";
import { HOLD_CHECK_PERSON } from "../held-sessions.js";
import { heldMessage } from "../line.js";
import { NOBODY_BEHIND } from "../../../calendar/privacy/session-people.js";
import type { HundredfoldConfig } from "../../../shared/types.js";

const here = vi.hoisted(() => ({ file: undefined as string | undefined, config: {} as unknown }));
vi.mock("../../../engines/claude-transcript-path.js", () => ({ findSessionTranscript: () => here.file }));
vi.mock("../../../shared/config.js", async (original) => ({ ...(await original<typeof import("../../../shared/config.js")>()), loadConfig: () => here.config as HundredfoldConfig }));
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

const { gatewayCheckDeps, transcriptsOf, engineRead } = await import("../check/start.js");
const { rememberHanded, forgetHanded } = await import("../handed.js");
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
    held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: ["held_check", "list_work_items"] }, people: NOBODY_BEHIND,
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

  it("takes a message as read by Claude Code when its own transcript holds it, and by opencode when the model has begun to answer it", () => {
    const id = checkChat();
    insertMessage(id, "user", "Count slowly to three");
    // no transcript yet, or one without it: not read
    expect(engineRead(id, "Count slowly to three")).toBe(false);
    here.file = path.join(folder, "t.jsonl");
    fs.writeFileSync(here.file, line({ type: "user", message: { role: "user", content: "something else" } }));
    expect(engineRead(id, "Count slowly to three")).toBe(false);
    fs.writeFileSync(here.file, line({ type: "user", message: { role: "user", content: heldMessage("Count slowly to three") } }));
    expect(engineRead(id, "Count slowly to three")).toBe(true);
    const oc = createSession({ engine: "opencode", source: "held-check", sourceRef: `held-check:opencode:9.9.9:${Math.random()}:one`, held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: ["held_check"] }, people: NOBODY_BEHIND }).id;
    made.push(oc);
    insertMessage(oc, "user", "Count slowly to three");
    expect(engineRead(oc, "Count slowly to three")).toBe(false);
    insertMessage(oc, "assistant", "One, two");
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
    for (const [config, server] of [[{}, "jinn"], [{ hundredfold: { mcpServerName: "hundredfold" } }, "hundredfold"]] as const) {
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
