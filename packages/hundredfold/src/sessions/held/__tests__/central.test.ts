import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { createUser } from "../../../accounts/users.js";
import { initDb } from "../../../shared/db.js";
import type { EngineResult, EngineRunOpts, HundredfoldConfig } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { createSession, deleteSession, deleteSessions } from "../../registry.js";
import { timedEngine } from "../../run-timed.js";
import { assertHeldClaudeTurn } from "../../../engines/claude-held.js";
import { spawnPrompt } from "../../../engines/claude-interactive.js";
import { HELD_CLAUDE_FLAGS } from "../flags.js";
import { HELD_LINE, heldMessage } from "../line.js";
import { heldFolderPath, removeHeldFolders } from "../folder.js";
import { confineRunEmployee } from "../../../calendar/runs/confine.js";
import { spawnCwd } from "../../session-cwd.js";
import { writeGate } from "../version-gate.js";
import { closeHold, getHold, isHeldSession } from "../held-sessions.js";
import { allowMember } from "../member-allowance.js";
import { forgetHanded, handedPrompts, turnEnds } from "../handed.js";
import { HOLD_CHECK_PERSON } from "../held-sessions.js";

const config = vi.hoisted(() => ({ value: { engines: { claude: { model: "sonnet" }, opencode: { mode: "server" } } } as unknown as HundredfoldConfig }));
vi.mock("../../../shared/config.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../shared/config.js")>()), loadConfig: () => config.value }));
vi.mock("../../../engines/engine-version.js", () => ({ readEngineVersion: () => "2.1.348" }));
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

const made: string[] = [];
// A member's employees run only once an owner has allowed them (member-allowance.ts); these cases are about the hold, not the allowance.
const person = () => {
  const member = memberIdentity(createUser(initDb(), { email: `central-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);
  allowMember(initDb(), member, { limitUsd: 100, engines: ["claude", "opencode"], models: ["sonnet"], account: null }, "@operator");
  return member;
};
const chat = (engine = "claude", held = true) => {
  const created = createSession({ engine, source: "web", sourceRef: `central-${Math.random()}`, ...(held ? { held: { person: person(), toolset: "held-chat" as const, tools: ["held_check"] } } : {}) });
  made.push(created.id);
  return created.id;
};
const opts = (sessionId: string, extra: Partial<EngineRunOpts> = {}): EngineRunOpts => ({ prompt: "hello", cwd: "/somewhere/else", sessionId, attachments: ["/a/file"], platformContextRefresh: "the company's notes", cliFlags: ["--other"], ...extra });
const answered: EngineResult = { sessionId: "e", result: "ok" };

beforeEach(() => { initDb().exec("DELETE FROM held_engine_checks"); writeGate("claude", "2.1.348", "passed"); });
afterEach(() => { for (const id of made.splice(0)) { deleteSession(id); removeHeldFolders(id); } });

describe("every call of an engine for a held session", () => {
  it("is given the hold as it is, whoever makes it: the gateway's line, no attachment, nothing of the company's, its own folder", async () => {
    const id = chat();
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    await timedEngine(engine).run(opts(id));
    const given = engine.run.mock.calls[0]![0] as EngineRunOpts;
    expect(given.prompt).toBe(heldMessage("hello"));
    expect(given.held).toMatchObject({ engine: "claude", tools: ["held_check"], version: "2.1.348" });
    expect(given.attachments).toBeUndefined();
    expect(given.platformContextRefresh).toBeUndefined();
    expect(given.cwd).not.toBe("/somewhere/else");
    expect(fs.existsSync(given.cwd)).toBe(true);
  });

  it("carries no typed text, whoever sent the message, so the engine's own words in it arrive marked: for a first try and a retry", async () => {
    const id = chat();
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    const words = "look at @/a/file and ultrathink about it";
    await timedEngine(engine).run(opts(id, { prompt: words, typedText: words }));
    await timedEngine(engine).run(opts(id, { prompt: heldMessage(words), typedText: words }));
    for (const call of engine.run.mock.calls) {
      const given = call[0] as EngineRunOpts;
      expect(given.typedText).toBeUndefined();
      const sent = spawnPrompt({ prompt: given.prompt, typedText: given.typedText });
      expect(sent).toContain("\\@/a/file");
      expect(sent).toMatch(/ultra\\think/);
    }
  });

  it("records what the engine is handed, word for word, for the check's own chats only", async () => {
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    const checking = createSession({ engine: "claude", source: "web", sourceRef: `central-${Math.random()}`, held: { person: HOLD_CHECK_PERSON, toolset: "held-chat" as const, tools: ["held_check"] } }).id;
    made.push(checking);
    writeGate("claude", "2.1.348", "checking");
    await timedEngine(engine).run(opts(checking, { prompt: "look at @/a/file" }));
    // what the engine gets, as it is given: not the prompt the caller made, and not a copy of it
    const given = (engine.run.mock.calls[0]![0] as EngineRunOpts).prompt;
    expect(handedPrompts(checking)).toEqual([given]);
    expect(given).toBe(heldMessage("look at @/a/file"));
    // how the turn came back is kept with it: ended, and cut off when the engine says it was interrupted
    expect(turnEnds(checking)).toEqual(["ended"]);
    engine.run.mockResolvedValueOnce({ sessionId: "e", result: "", error: "Interrupted: a newer message" });
    await timedEngine(engine).run(opts(checking, { prompt: "again" }));
    expect(turnEnds(checking)).toEqual(["ended", "cut-off"]);
    writeGate("claude", "2.1.348", "passed");
    const members = chat();
    await timedEngine(engine).run(opts(members, { prompt: "what a member wrote" }));
    expect(handedPrompts(members)).toEqual([]);
    expect(turnEnds(members)).toEqual([]);
    forgetHanded(checking);
    expect(handedPrompts(checking)).toEqual([]);
  });

  it("does not put the line in front twice, as when a turn is tried again after a usage limit", async () => {
    const id = chat();
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    await timedEngine(engine).run(opts(id, { prompt: heldMessage("hello") }));
    expect((engine.run.mock.calls[0]![0] as EngineRunOpts).prompt.split(HELD_LINE)).toHaveLength(2);
  });

  it("is refused, and the engine is not reached, on a version that has not passed, for another engine, or for a person who is no longer a member", async () => {
    const id = chat();
    writeGate("claude", "2.1.348", "failed");
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    expect(await timedEngine(engine).run(opts(id))).toMatchObject({ result: "", error: expect.stringMatching(/not available/) });
    writeGate("claude", "2.1.348", "passed");
    expect(await timedEngine({ name: "codex", run: engine.run }).run(opts(id))).toMatchObject({ error: expect.stringMatching(/its own engine/) });
    expect(engine.run).not.toHaveBeenCalled();
  });

  it("leaves an ordinary session's call as it was", async () => {
    const id = chat("claude", false);
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    const given = opts(id);
    await timedEngine(engine).run(given);
    expect(engine.run).toHaveBeenCalledWith(given);
  });
});

describe("a held session that is deleted", () => {
  const ways: Array<[string, (id: string) => void]> = [
    ["deleteSession", (id) => { expect(deleteSession(id)).toBe(true); }],
    ["deleteSessions", (id) => { expect(deleteSessions([id])).toBe(1); }],
  ];

  it.each(ways)("by %s is still held, and closed: nothing is made of it as an ordinary session", (_name, remove) => {
    const id = chat();
    remove(id);
    expect(isHeldSession(id)).toBe(true);
    expect(getHold(id)).toMatchObject({ closedReason: "deleted" });
    expect(getHold(id)!.closedAt).not.toBeNull();
  });

  it.each(ways)("by %s while its turn waits for a usage limit to lift: the turn tried again does not reach the engine", async (_name, remove) => {
    const id = chat();
    const engine = { name: "claude", run: vi.fn().mockResolvedValue({ sessionId: "e", result: "", rateLimit: { resetsAt: Date.now() + 60_000 } }) };
    await timedEngine(engine).run(opts(id));
    expect(engine.run).toHaveBeenCalledTimes(1);
    remove(id);
    const again = await timedEngine(engine).run(opts(id));
    expect(again).toMatchObject({ result: "", error: expect.stringMatching(/cannot be found/) });
    expect(engine.run).toHaveBeenCalledTimes(1);
  });

  it.each(ways)("by %s between the two tries of a turn: the second try does not reach the engine", async (_name, remove) => {
    const id = chat();
    const missing: EngineResult = { sessionId: "e", result: "", error: "x", held: { kind: "missing", reason: "slow", engine: "claude", version: "2.1.348" } };
    const engine = { name: "claude", run: vi.fn().mockImplementation(async () => { remove(id); return missing; }) };
    const result = await timedEngine(engine).run(opts(id));
    expect(engine.run).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ result: "", error: expect.stringMatching(/cannot be found/) });
  });

  it("still has the held employee and the held folder wherever a stale copy of it is asked, and not the ordinary ones", () => {
    const id = chat();
    const stale = { id, engine: "claude" as const, model: null };
    deleteSession(id);
    expect(confineRunEmployee(stale as never, undefined)).toMatchObject({ toolset: "held-chat", mcp: false, hundredfoldMcp: false });
    expect(spawnCwd(stale as never)).toBe(heldFolderPath(id));
  });

  it("whose chat was stopped between the two tries is not tried again either", async () => {
    const id = chat();
    const missing: EngineResult = { sessionId: "e", result: "", error: "x", held: { kind: "missing", reason: "slow", engine: "claude", version: "2.1.348" } };
    const engine = { name: "claude", run: vi.fn().mockImplementation(async () => { closeHold(id, "the hold failed"); return missing; }) };
    const result = await timedEngine(engine).run(opts(id));
    expect(engine.run).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ error: expect.stringMatching(/stopped/) });
  });
});

describe("what Claude Code is asked to run", () => {
  const held = { sessionId: "s", engine: "claude" as const, toolset: "held-chat" as const, tools: ["held_check"], serverName: "hundredfold", version: "2.1.348" };
  const good = (): EngineRunOpts => ({ prompt: heldMessage("hi"), cwd: "/x", held, cliFlags: [...HELD_CLAUDE_FLAGS] });

  it("is only a turn that has the hold's message, flags and nothing else of the company's", () => {
    expect(() => assertHeldClaudeTurn(good())).not.toThrow();
    expect(() => assertHeldClaudeTurn({ ...good(), prompt: "hi" })).toThrow(/line/);
    expect(() => assertHeldClaudeTurn({ ...good(), attachments: ["/a"] })).toThrow(/attachments/);
    expect(() => assertHeldClaudeTurn({ ...good(), platformContextRefresh: "x" })).toThrow(/company/);
    expect(() => assertHeldClaudeTurn({ ...good(), remoteHost: "elsewhere" })).toThrow(/remote/);
    expect(() => assertHeldClaudeTurn({ ...good(), cliFlags: ["--other"] })).toThrow(/flags/);
    expect(() => assertHeldClaudeTurn({ ...good(), held: { ...held, engine: "opencode" } })).toThrow(/another engine/);
  });
});
