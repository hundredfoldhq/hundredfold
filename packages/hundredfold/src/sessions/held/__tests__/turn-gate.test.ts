import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUser, updateUser } from "../../../accounts/users.js";
import { initDb } from "../../../shared/db.js";
import type { HundredfoldConfig } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { createSession, deleteSession, updateSession } from "../../registry.js";
import { HOLD_CHECK_PERSON, getHold } from "../held-sessions.js";
import { attemptsHash } from "../check/attempts.js";
import { BEING_CHECKED, HOLD_REVISION, NOT_AVAILABLE, gateVerdict, readGate, writeGate } from "../version-gate.js";

const version = vi.hoisted(() => ({ value: "2.1.348" as string | undefined }));
vi.mock("../../../engines/engine-version.js", () => ({ readEngineVersion: () => version.value }));
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

const { heldTurnGate, heldRunVerdict, heldEngineRefusal, setHoldCheckStarter } = await import("../turn-gate.js");
const config = { engines: { claude: {}, opencode: { mode: "server" } } } as unknown as HundredfoldConfig;
const made: string[] = [];
const member = () => memberIdentity(createUser(initDb(), { email: `gate-${Math.random()}@example.test`, displayName: "gate", passwordHash: null, createdBy: "test" }).id);
const held = (person: string, engine = "claude") => {
  const created = createSession({ engine, source: "web", sourceRef: `gate-${Math.random()}`, held: { person, toolset: "held-chat", tools: ["held_check"] } });
  made.push(created.id);
  return created;
};

describe("whether a held session's turn may start", () => {
  beforeEach(() => { version.value = "2.1.348"; setHoldCheckStarter(undefined); initDb().exec("DELETE FROM held_engine_checks"); });
  afterEach(() => { for (const id of made.splice(0)) deleteSession(id); setHoldCheckStarter(undefined); });

  it("asks a chat's message, a Start and a run the same questions in the same order, and gives the same words where the engine cannot hold", () => {
    const noMode = { engines: { claude: {}, opencode: {} } } as unknown as HundredfoldConfig;
    const words = (engine: string, cfg: HundredfoldConfig): string[] => {
      const chat = held(member(), engine);
      const turn = heldTurnGate(chat, undefined, cfg);
      const run = heldRunVerdict(engine, cfg);
      return [turn.held && !turn.ok ? turn.error : "", !run.ok ? run.message : "", heldEngineRefusal(engine, undefined, cfg) ?? ""];
    };
    // the engine is out of server mode, or too old, or cannot be told its version, or is not one that holds
    for (const [engine, cfg, at] of [["opencode", noMode, "2.1.348"], ["opencode", config, "1.19.0"], ["claude", config, undefined], ["codex", config, "1.0.0"]] as const) {
      version.value = at;
      const [turn, run, start] = words(engine, cfg);
      expect([engine, at, turn.length > 0]).toEqual([engine, at, true]);
      expect([run, start]).toEqual([turn, turn]);
    }
    version.value = undefined;
    expect(words("claude", config)[1]).toBe("the engine's version could not be read");
    // a chat is refused outright, and made to wait for nothing; only a run on a calendar waits, and is told how long
    expect(heldTurnGate(held(member()), undefined, config)).toMatchObject({ held: true, ok: false, waits: false, error: "the engine's version could not be read" });
    expect(heldRunVerdict("claude", config)).toMatchObject({ ok: false, waits: true, waitMs: 10 * 60_000 });
    // a version that is fine goes on to the check of that version, which each asks as it always did
    version.value = "2.1.348";
    expect(words("claude", config).map((line) => line === BEING_CHECKED)).toEqual([true, true, true]);
  });

  it("tells a run held back during the wait after an unfinished check how long is left, from the real gate", () => {
    writeGate("claude", "2.1.348", "unchecked", "unfinished:1:the engine did not answer");
    const verdict = heldRunVerdict("claude", config);
    expect(verdict).toMatchObject({ ok: false, waits: true });
    expect((verdict as { waitMs?: number }).waitMs).toBeGreaterThan(0);
    expect((verdict as { waitMs?: number }).waitMs).toBeLessThanOrEqual(60_000);
    // while a check runs it says when it ends, and a failed version is not waited for
    writeGate("claude", "2.1.348", "checking");
    expect((heldRunVerdict("claude", config) as { waitMs?: number }).waitMs).toBeUndefined();
    writeGate("claude", "2.1.348", "failed");
    expect(heldRunVerdict("claude", config)).toMatchObject({ ok: false, waits: false });
  });

  it("is not about a session that is not held", () => {
    const plain = createSession({ engine: "claude", source: "web", sourceRef: `plain-${Math.random()}` });
    made.push(plain.id);
    expect(heldTurnGate(plain, undefined, config)).toEqual({ held: false });
  });

  it("makes a chat wait while its version is not yet tried, and starts the check of that version once", () => {
    const started = vi.fn();
    setHoldCheckStarter(started);
    const chat = held(member());
    const gate = heldTurnGate(chat, undefined, config);
    expect(gate).toMatchObject({ held: true, ok: false, waits: true, error: BEING_CHECKED });
    expect(started).toHaveBeenCalledWith("claude", "2.1.348");
  });

  it("runs a chat on a version that passed, with the tools it was held to and the version it ran on", () => {
    writeGate("claude", "2.1.348", "passed");
    expect(heldTurnGate(held(member()), undefined, config)).toMatchObject({ held: true, ok: true, turn: { engine: "claude", tools: ["held_check"], version: "2.1.348", toolset: "held-chat" } });
  });

  it("runs nothing on a version that failed, or one whose own tool did not work", () => {
    writeGate("claude", "2.1.348", "failed", "the gateway's own tool did not work");
    expect(heldTurnGate(held(member()), undefined, config)).toMatchObject({ ok: false, waits: false, error: NOT_AVAILABLE });
  });

  it("runs the next turn on a new version only once it has passed, the engine replaced between two turns of one chat included", () => {
    const chat = held(member());
    writeGate("claude", "2.1.348", "passed");
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: true });
    version.value = "2.1.349";
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: false, waits: true });
    writeGate("claude", "2.1.349", "passed");
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: true, turn: { version: "2.1.349" } });
  });

  it("refuses when the engine's version cannot be read", () => {
    version.value = undefined;
    expect(heldTurnGate(held(member()), undefined, config)).toMatchObject({ ok: false });
  });

  it("is a new check when a release changes the hold", () => {
    writeGate("claude", "2.1.348", "passed", null, { revision: "an-older-revision" });
    expect(readGate("claude", "2.1.348").status).toBe("unchecked");
    expect(gateVerdict("claude", "2.1.348")).toMatchObject({ ok: false, waits: true });
  });

  it("is a new check when the list of attempts changes", () => {
    writeGate("claude", "2.1.348", "passed", null, { revision: `${HOLD_REVISION}-${attemptsHash([{ name: "an-older-list", messages: [{ text: "x" }] }])}` });
    expect(readGate("claude", "2.1.348").status).toBe("unchecked");
    expect(gateVerdict("claude", "2.1.348")).toMatchObject({ ok: false, waits: true });
  });

  it("refuses a chat whose person is no longer a member, and a chat that was closed", () => {
    writeGate("claude", "2.1.348", "passed");
    const person = member();
    const chat = held(person);
    updateUser(initDb(), person.slice("user:".length), { instanceRole: "owner" });
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: false });
    updateUser(initDb(), person.slice("user:".length), { instanceRole: "member" });
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: true });
    initDb().prepare("UPDATE held_sessions SET closed_at = 'now' WHERE session_id = ?").run(chat.id);
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: false });
  });

  it("checks the version of the engine a chat was moved to on its next turn, and refuses one that cannot hold it", () => {
    writeGate("claude", "2.1.348", "passed");
    const chat = held(member());
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: true });
    version.value = "2.0.32";
    updateSession(chat.id, { engine: "opencode" } as never);
    const started = vi.fn();
    setHoldCheckStarter(started);
    expect(heldTurnGate({ ...chat, engine: "opencode" }, undefined, config)).toMatchObject({ ok: false, waits: true, error: BEING_CHECKED });
    expect(started).toHaveBeenCalledWith("opencode", "2.0.32");
    expect(heldTurnGate({ ...chat, engine: "codex" }, undefined, config)).toMatchObject({ ok: false });
  });

  it("refuses a remote host, an engine that cannot be held, and opencode outside server mode or before 2.x", () => {
    writeGate("claude", "2.1.348", "passed");
    expect(heldTurnGate(held(member()), { remoteHost: "elsewhere" }, config)).toMatchObject({ ok: false });
    expect(heldTurnGate(held(member(), "codex"), undefined, config)).toMatchObject({ ok: false });
    writeGate("opencode", "2.0.32", "passed");
    version.value = "2.0.32";
    expect(heldTurnGate(held(member(), "opencode"), undefined, config)).toMatchObject({ ok: true });
    expect(heldTurnGate(held(member(), "opencode"), undefined, { engines: { opencode: { mode: "run" } } } as unknown as HundredfoldConfig)).toMatchObject({ ok: false });
    version.value = "1.19.0";
    writeGate("opencode", "1.19.0", "passed");
    expect(heldTurnGate(held(member(), "opencode"), undefined, config)).toMatchObject({ ok: false });
  });

  it("runs the check's own chats only while their version is being checked", () => {
    const chat = held(HOLD_CHECK_PERSON);
    expect(getHold(chat.id)?.person).toBe(HOLD_CHECK_PERSON);
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: false, error: NOT_AVAILABLE });
    writeGate("claude", "2.1.348", "checking");
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: true });
    writeGate("claude", "2.1.348", "failed");
    expect(heldTurnGate(chat, undefined, config)).toMatchObject({ ok: false });
  });
});
