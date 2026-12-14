import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  EMPLOYEE,
  connectorMessage,
  connectorStub,
  createTestHome,
  engineResult,
  scriptedEngine,
  testConfig,
} from "./helpers/turn-parity-harness.js";

/**
 * A session's Claude thread ids are kept per account (FR-079), with the active
 * engine's id mirrored in `engineSessionId`. When the account a session runs on
 * changes outside the override machinery (its employee's profile pointed at
 * another login), the mirror still names the old account's thread. Claude Code
 * will not resume that thread on the new login, so it must be read as "no
 * conversation on this account": the turn starts fresh, handed the session's
 * recent messages, with a notice, in one engine start. A dead thread is cleared
 * from the slot it was read from, so it is never resumed again.
 */

createTestHome("hundredfold-account-change-thread-");
const dbModule = await import("../../shared/db.js");
const { registerEmployeeAccountResolver } = await import("../../shared/engine-account.js");

let registry: typeof import("../registry.js");
let ManagerClass: typeof import("../manager.js").SessionManager;
let clearDeadEngineSession: typeof import("../turn/settle.js").clearDeadEngineSession;

const OLD = "claude@builder@build-box:aaaa";
const NEW = "claude@builder@build-box:bbbb";
let account = OLD;

beforeAll(async () => {
  [registry, { SessionManager: ManagerClass }, { clearDeadEngineSession }] = await Promise.all([
    import("../registry.js"), import("../manager.js"), import("../turn/settle.js"),
  ]);
  dbModule.initDb();
});

beforeEach(() => {
  dbModule.initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
  account = OLD;
  registerEmployeeAccountResolver((name) => (name === EMPLOYEE ? account : "claude"));
});

afterEach(() => registerEmployeeAccountResolver(undefined));

/** A session of the fixture employee, with `refs` and `mirror` written as they are stored. */
function row(refs: Record<string, { id?: string; model?: string }> | null, mirror: string | null) {
  const s = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:acct-${Math.random().toString(16).slice(2)}`, employee: EMPLOYEE });
  return registry.updateSession(s.id, { engineSessions: refs, engineSessionId: mirror } as never)!;
}

describe("reading the thread after the session's account changed", () => {
  it("does not hand the current account another account's thread through the mirror", () => {
    const s = row({ [OLD]: { id: "t1" } }, "t1");
    account = NEW;
    expect(registry.getEngineSessionRef(registry.getSession(s.id)!, "claude").id).toBeUndefined();
    expect(registry.claudeThreadOnAnotherAccount(registry.getSession(s.id)!)).toBe("t1");
  });

  it("does not hand a named profile the default account's thread through the mirror", () => {
    const s = row({ claude: { id: "d1" }, [OLD]: { id: "t1" } }, "d1");
    expect(registry.getEngineSessionRef(registry.getSession(s.id)!, "claude").id).toBe("t1");
    // The row is mirrored on the default account's thread; the employee's own slot is empty.
    const t = row({ claude: { id: "d1" }, [OLD]: { model: "opus" } }, "d1");
    expect(registry.getEngineSessionRef(registry.getSession(t.id)!, "claude").id).toBeUndefined();
  });

  it("still resumes its own account's thread", () => {
    const s = row({ [OLD]: { id: "t1" }, [NEW]: { id: "t2" } }, "t1");
    account = NEW;
    expect(registry.getEngineSessionRef(registry.getSession(s.id)!, "claude").id).toBe("t2");
    expect(registry.claudeThreadOnAnotherAccount(registry.getSession(s.id)!)).toBeUndefined();
  });

  it("still resumes a row written before thread ids were kept per account", () => {
    const legacySlot = row({ claude: { id: "t0" } }, "t0");
    expect(registry.getEngineSessionRef(legacySlot, "claude").id).toBe("t0");
    const mirrorOnly = row(null, "t0");
    expect(registry.getEngineSessionRef(mirrorOnly, "claude").id).toBe("t0");
    expect(registry.claudeThreadOnAnotherAccount(mirrorOnly)).toBeUndefined();
    // A mirror no account's slot names is a pre-account thread as well.
    const unslotted = row({ [OLD]: { model: "opus" } }, "t0");
    expect(registry.getEngineSessionRef(unslotted, "claude").id).toBe("t0");
  });
});

describe("the terminal view after the session's account changed", () => {
  it("opens the other account's thread, where the operator answers Claude Code's account choice", () => {
    const s = row({ [OLD]: { id: "t1" } }, "t1");
    account = NEW;
    expect(registry.terminalResumeId(registry.getSession(s.id)!)).toBe("t1");
    const own = row({ [OLD]: { id: "t1" }, [NEW]: { id: "t2" } }, "t1");
    expect(registry.terminalResumeId(registry.getSession(own.id)!)).toBe("t2");
  });

  it("does not file the other account's thread as this account's when its SessionStart reports it", () => {
    const s = row({ [OLD]: { id: "t1", model: "opus" } }, "t1");
    account = NEW;
    registry.recordEngineSessionId(s.id, "claude", "t1");
    const after = registry.getSession(s.id)!;
    expect(after.engineSessions?.[NEW]?.id).toBeUndefined();
    expect(after.engineSessions?.[OLD]?.id).toBe("t1");
    expect(registry.getEngineSessionRef(after, "claude").id).toBeUndefined();
    // A conversation the operator copied to this login has its own id, and is this account's.
    registry.recordEngineSessionId(s.id, "claude", "t1-copy");
    expect(registry.getEngineSessionRef(registry.getSession(s.id)!, "claude").id).toBe("t1-copy");
  });
});

describe("switching away after the session's account changed", () => {
  it("does not park the other account's thread under the account it leaves", () => {
    const s = row({ [OLD]: { id: "t1", model: "opus" } }, "t1");
    account = NEW;
    registry.switchSessionTarget(s.id, { engine: "codex", model: "gpt-5.5" });
    const after = registry.getSession(s.id)!;
    expect(after.engineSessions?.[NEW]?.id).toBeUndefined();
    expect(after.engineSessions?.[OLD]?.id).toBe("t1");
    registry.switchSessionTarget(s.id, { engine: "claude", model: "opus" });
    expect(registry.getEngineSessionRef(registry.getSession(s.id)!, "claude").id).toBeUndefined();
  });
});

describe("clearing a dead Claude thread", () => {
  it("clears the current account's slot, not only the bare `claude` one", () => {
    const s = row({ [OLD]: { id: "dead", model: "opus" }, [NEW]: { id: "t2" } }, "dead");
    clearDeadEngineSession(s.id, "claude", { lostConversation: true });
    const after = registry.getSession(s.id)!;
    expect(after.engineSessions?.[OLD]?.id).toBeUndefined();
    expect(after.engineSessionId).toBeNull();
    expect(registry.getEngineSessionRef(after, "claude").id).toBeUndefined();
    // Another account's thread is still that account's.
    expect(after.engineSessions?.[NEW]?.id).toBe("t2");
  });

  it("leaves the default account's thread alone, and does not then read it as the named account's", () => {
    // Every turn records its model with the thread id, so a retired account slot keeps it as a stub.
    const s = row({ claude: { id: "d1", model: "opus" }, [OLD]: { id: "dead", model: "opus" } }, "dead");
    clearDeadEngineSession(s.id, "claude", { lostConversation: true });
    const after = registry.getSession(s.id)!;
    expect(after.engineSessions?.claude?.id).toBe("d1");
    expect(registry.getEngineSessionRef(after, "claude").id).toBeUndefined();
    account = "claude";
    expect(registry.getEngineSessionRef(registry.getSession(s.id)!, "claude").id).toBe("d1");
  });

  it("clears a pre-account row's `claude` slot, which is the thread it resumed", () => {
    const s = row({ claude: { id: "dead" } }, "dead");
    clearDeadEngineSession(s.id, "claude", { lostConversation: true });
    const after = registry.getSession(s.id)!;
    expect(after.engineSessions?.claude?.id).toBeUndefined();
    expect(registry.getEngineSessionRef(after, "claude").id).toBeUndefined();
  });

  it("clears the substitute's slot when the dead thread was the substitute's", () => {
    const s = row({ [OLD]: { id: "own" }, [NEW]: { id: "dead" } }, "dead");
    registry.updateSession(s.id, { transportMeta: { engineOverride: { substituteAccount: NEW, originalAccount: OLD, originalEngine: "claude" } } } as never);
    clearDeadEngineSession(s.id, "claude", { lostConversation: true });
    const after = registry.getSession(s.id)!;
    expect(after.engineSessions?.[NEW]?.id).toBeUndefined();
    expect(after.engineSessions?.[OLD]?.id).toBe("own");
    expect(registry.getEngineSessionRef(after, "claude").id).toBe("own");
  });
});

describe("the first turn after the session's account changed", () => {
  it("declines a native command sent first, rather than start an empty conversation the next turn carries on in", async () => {
    const claude = scriptedEngine("claude", [
      engineResult({ sessionId: "native-1", result: "hello", cost: 0.01, numTurns: 1 }),
      engineResult({ sessionId: "native-2", result: "answered on the new account", cost: 0.01, numTurns: 1 }),
    ]);
    const resumedWith: Array<string | undefined> = [];
    const prompts: string[] = [];
    const run = claude.run.bind(claude);
    claude.run = async (opts: { sessionId?: string; resumeSessionId?: string; prompt?: string }) => {
      resumedWith.push(opts.resumeSessionId);
      prompts.push(opts.prompt ?? "");
      return run(opts);
    };
    const manager = new ManagerClass(testConfig(), new Map([["claude", claude]]) as never, "account-change-command-boot");
    const key = `stub:account-change-command-${Math.random().toString(16).slice(2)}`;
    const connector = connectorStub();
    const employee = { name: EMPLOYEE, engine: "claude", persona: "Account change fixture" };
    const first = await manager.route(connectorMessage(key, "one"), connector, { employee: employee as never });
    const id = first!.sessionId;

    account = NEW;
    await manager.route(connectorMessage(key, "/usage"), connector, { employee: employee as never });
    expect(claude.runs).toBe(1);
    expect(registry.getSession(id)!.engineSessions?.[NEW]?.id).toBeUndefined();
    expect(connector.replies.some((reply) => reply.includes("`/usage` was not run"))).toBe(true);

    await manager.route(connectorMessage(key, "three"), connector, { employee: employee as never });
    expect(resumedWith).toEqual([undefined, undefined]);
    expect(prompts[1]).toContain("USER: one");
    expect(prompts[1]).toMatch(/CURRENT MESSAGE:\nthree$/);
    expect(registry.getSession(id)!.engineSessions?.[NEW]?.id).toBe("native-2");
    expect(connector.replies.filter((reply) => reply.includes("could not be resumed"))).toHaveLength(1);
  });

  it("starts fresh with the session so far even when the terminal was opened first", async () => {
    const claude = scriptedEngine("claude", [
      engineResult({ sessionId: "native-1", result: "hello", cost: 0.01, numTurns: 1 }),
      engineResult({ sessionId: "native-2", result: "answered on the new account", cost: 0.01, numTurns: 1 }),
    ]);
    const resumedWith: Array<string | undefined> = [];
    const prompts: string[] = [];
    const run = claude.run.bind(claude);
    claude.run = async (opts: { sessionId?: string; resumeSessionId?: string; prompt?: string }) => {
      resumedWith.push(opts.resumeSessionId);
      prompts.push(opts.prompt ?? "");
      return run(opts);
    };
    const manager = new ManagerClass(testConfig(), new Map([["claude", claude]]) as never, "account-change-terminal-boot");
    const key = `stub:account-change-terminal-${Math.random().toString(16).slice(2)}`;
    const connector = connectorStub();
    const employee = { name: EMPLOYEE, engine: "claude", persona: "Account change fixture" };
    const first = await manager.route(connectorMessage(key, "one"), connector, { employee: employee as never });
    const id = first!.sessionId;

    account = NEW;
    // The terminal view opens the old thread; Claude Code's SessionStart{resume} reports it before refusing it.
    expect(registry.terminalResumeId(registry.getSession(id)!)).toBe("native-1");
    registry.recordEngineSessionId(id, "claude", "native-1");
    await manager.route(connectorMessage(key, "two"), connector, { employee: employee as never });

    expect(resumedWith).toEqual([undefined, undefined]);
    expect(prompts[1]).toContain("USER: one");
    expect(prompts[1]).toMatch(/CURRENT MESSAGE:\ntwo$/);
    const session = registry.getSession(id)!;
    expect(session.engineSessions?.[NEW]?.id).toBe("native-2");
    expect(session.engineSessions?.[OLD]?.id).toBe("native-1");
    expect(connector.replies.filter((reply) => reply.includes("could not be resumed"))).toHaveLength(1);
  });


  it("starts fresh in one engine start, given the session so far, and says why", async () => {
    const claude = scriptedEngine("claude", [
      engineResult({ sessionId: "native-1", result: "hello", cost: 0.01, numTurns: 1 }),
      engineResult({ sessionId: "native-2", result: "answered on the new account", cost: 0.01, numTurns: 1 }),
      engineResult({ sessionId: "native-2", result: "still here", cost: 0.01, numTurns: 1 }),
    ]);
    const resumedWith: Array<string | undefined> = [];
    const prompts: string[] = [];
    const run = claude.run.bind(claude);
    claude.run = async (opts: { sessionId?: string; resumeSessionId?: string; prompt?: string }) => {
      resumedWith.push(opts.resumeSessionId);
      prompts.push(opts.prompt ?? "");
      return run(opts);
    };
    const manager = new ManagerClass(testConfig(), new Map([["claude", claude]]) as never, "account-change-boot");
    const key = `stub:account-change-${Math.random().toString(16).slice(2)}`;
    const connector = connectorStub();
    const employee = { name: EMPLOYEE, engine: "claude", persona: "Account change fixture" };
    const first = await manager.route(connectorMessage(key, "one"), connector, { employee: employee as never });
    const id = first!.sessionId;
    expect(registry.getSession(id)!.engineSessions?.[OLD]?.id).toBe("native-1");

    account = NEW;
    await manager.route(connectorMessage(key, "two"), connector, { employee: employee as never });

    expect(resumedWith).toEqual([undefined, undefined]);
    expect(claude.runs).toBe(2);
    expect(prompts[1]).toContain("USER: one");
    expect(prompts[1]).toContain("ASSISTANT: hello");
    expect(prompts[1]).toMatch(/CURRENT MESSAGE:\ntwo$/);
    const session = registry.getSession(id)!;
    expect(session).toMatchObject({ status: "idle", lastError: null });
    expect(session.engineSessions?.[NEW]?.id).toBe("native-2");
    expect(session.engineSessions?.[OLD]?.id).toBe("native-1");
    expect(session.transportMeta?.["lostConversationEngine"]).toBeUndefined();
    const notices = connector.replies.filter((reply) => reply.includes("could not be resumed"));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("another account");

    // The next turn on the new account resumes the new account's thread, with no notice.
    await manager.route(connectorMessage(key, "three"), connector, { employee: employee as never });
    expect(resumedWith[2]).toBe("native-2");
    expect(connector.replies.filter((reply) => reply.includes("could not be resumed"))).toHaveLength(1);
  });
});
