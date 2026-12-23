import { describe, expect, it } from "vitest";
import { conversationOnAnotherAccountFailure, processStartFailure } from "../../shared/process-start.js";
import { LOST_CONVERSATION_META_KEY } from "../sync-markers.js";
import { ACCOUNT_A, CLAUDE_B, DIR_A, DIR_B, answer, claudeProfileFromDir, employee, failed, handleRateLimit, limitedTurn, newSession, reg, scripted, useWalkHarness } from "./fallback-walk-harness.js";

/** A hop never leaves the turn on a thread its target cannot resume (docs/fallback-chains.md, Context across a hop). */

useWalkHarness();

const { resolveTurnPrompt } = await import("../turn/preflight.js");

const accountB = () => `claude:${claudeProfileFromDir(DIR_B).key}`;
/** The prompt the session's next message would be sent with, as preflight builds it. */
function nextTurnPrompt(id: string): string {
  const session = reg.getSession(id)!;
  return resolveTurnPrompt(session, "claude", "and then?", Boolean(reg.getEngineSessionRef(session).id)).promptToRun;
}
const owesHistory = (id: string) => (reg.getSession(id)!.transportMeta as Record<string, unknown>)[LOST_CONVERSATION_META_KEY];
/** What Claude Code's adapter reports when `--resume` names a conversation the profile does not have. */
const missing = (id: string) => failed(processStartFailure("claude", { exitCode: 1, signal: 0 }, `No conversation found with session ID: ${id}`));

function sessionWithThreadOnB(threadOnB: string): string {
  const id = newSession();
  reg.updateSession(id, { engineSessions: { [ACCOUNT_A]: { id: "a-thread" }, [accountB()]: { id: threadOnB } } } as never);
  reg.insertMessage(id, "user", "draft the release notes");
  reg.insertMessage(id, "assistant", "drafted on A");
  reg.insertMessage(id, "user", "now publish them");
  return id;
}

describe("a hop to a thread that cannot be resumed", () => {
  it("never passes the left account's id to another account, and hands the conversation over", async () => {
    const { engines, calls } = scripted((call) => (call.resume ? missing(call.resume) : answer("on B", "b-thread")));
    const id = sessionWithThreadOnB("a-thread");
    const outcome = await handleRateLimit(limitedTurn(id, employee({ fallback: [CLAUDE_B] }), engines).opts);

    expect(calls.map((call) => [call.profileDir, call.resume])).toEqual([[DIR_B, undefined]]);
    expect(calls[0]!.prompt).toContain("ASSISTANT: drafted on A");
    expect(outcome).toMatchObject({ kind: "fallback", result: { result: "on B" } });
    expect(reg.getSession(id)!.engineSessions?.[accountB()]?.id).toBe("b-thread");
    expect(reg.getSession(id)!.engineSessions?.[ACCOUNT_A]?.id).toBe("a-thread");
  });

  it("runs the link again in a fresh conversation when the other account no longer has its own thread", async () => {
    const { engines, calls } = scripted((call) => (call.resume ? missing(call.resume) : answer("on B", "b-new")));
    const id = sessionWithThreadOnB("b-gone");
    const turn = limitedTurn(id, employee({ fallback: [CLAUDE_B] }), engines);
    const outcome = await handleRateLimit(turn.opts);

    expect(calls.map((call) => [call.profileDir, call.resume])).toEqual([[DIR_B, "b-gone"], [DIR_B, undefined]]);
    expect(turn.seen.threadsLost).toEqual([{ engine: "claude", otherAccount: false, reported: "No conversation found with session ID: b-gone" }]);
    expect(calls[1]!.prompt).toMatch(/^Continue this conversation and respond to the current message\./);
    expect(calls[1]!.prompt).toContain("ASSISTANT: drafted on A");
    expect(outcome).toMatchObject({ kind: "fallback", result: { result: "on B" } });
    expect(reg.getSession(id)!.engineSessionId).toBe("b-new");
    expect(reg.getSession(id)!.engineSessions?.[accountB()]?.id).toBe("b-new");
    expect(owesHistory(id)).toBeUndefined();
    expect(nextTurnPrompt(id)).toBe("and then?");
  });

  it("starts a fresh conversation, too, when the engine refuses the thread as another account's", async () => {
    const refused = (id: string) => failed(conversationOnAnotherAccountFailure("claude", id));
    const { engines, calls } = scripted((call) => (call.resume ? refused(call.resume) : answer("on B", "b-new")));
    const id = sessionWithThreadOnB("b-theirs");
    const turn = limitedTurn(id, employee({ fallback: [CLAUDE_B] }), engines);
    await handleRateLimit(turn.opts);

    expect(calls.map((call) => call.resume)).toEqual(["b-theirs", undefined]);
    expect(turn.seen.threadsLost).toEqual([{ engine: "claude", otherAccount: true }]);
  });

  it("drops the left account's id from the other account and keeps the history owed when the fresh run reports no thread", async () => {
    const { engines } = scripted(() => failed("socket hang up ECONNRESET"));
    const id = sessionWithThreadOnB("a-thread");
    await handleRateLimit(limitedTurn(id, employee({ fallback: [CLAUDE_B] }), engines).opts);

    expect(reg.getSession(id)!.engineSessions?.[accountB()]?.id).toBeUndefined();
    expect(reg.getSession(id)!.engineSessions?.[ACCOUNT_A]?.id).toBe("a-thread");
    expect(nextTurnPrompt(id)).toContain("drafted on A");
  });

  it("does not run a link again for a turn that was stopped while it was starting", async () => {
    let id = "";
    const { engines, calls } = scripted((call) => {
      reg.updateSession(id, { status: "idle" } as never);
      return missing(call.resume!);
    });
    id = sessionWithThreadOnB("b-gone");
    await handleRateLimit(limitedTurn(id, employee({ fallback: [CLAUDE_B] }), engines).opts);

    expect(calls).toHaveLength(1);
  });

  it("does not keep the dead id, and keeps the history owed, when the fresh run reports no thread of its own", async () => {
    const { engines } = scripted((call) => (call.resume ? missing(call.resume) : failed("socket hang up ECONNRESET")));
    const id = sessionWithThreadOnB("b-gone");
    await handleRateLimit(limitedTurn(id, employee({ fallback: [CLAUDE_B] }), engines).opts);

    expect(reg.getSession(id)!.engineSessions?.[accountB()]?.id).toBeUndefined();
    expect(reg.getSession(id)!.engineSessionId).toBeNull();
    expect(nextTurnPrompt(id)).toContain("drafted on A");
  });

  it("does not wrap an engine command in a handoff to run it again", async () => {
    const { engines, calls } = scripted((call) => (call.resume ? missing(call.resume) : answer("on B", "b-new")));
    const id = sessionWithThreadOnB("b-gone");
    const turn = limitedTurn(id, employee({ fallback: [CLAUDE_B] }), engines);
    await handleRateLimit({ ...turn.opts, prompt: "/compact" });

    expect(calls.map((call) => call.resume)).toEqual(["b-gone"]);
  });

  it("recovers a same-account model hop whose thread is gone", async () => {
    const { engines, calls } = scripted((call) => (call.resume ? missing(call.resume) : answer("on sonnet", "a-new")));
    const id = newSession();
    reg.insertMessage(id, "user", "now publish them");
    await handleRateLimit(limitedTurn(id, employee({ fallback: [{ engine: "claude", profile: "A", model: "sonnet" }] }), engines).opts);

    expect(calls.map((call) => [call.profileDir, call.model, call.resume])).toEqual([[DIR_A, "sonnet", "a-thread"], [DIR_A, "sonnet", undefined]]);
    expect(reg.getSession(id)!.engineSessionId).toBe("a-new");
  });

  it("leaves any other failure of a resumed link as the turn's failure, run once", async () => {
    const { engines, calls } = scripted(() => failed("socket hang up ECONNRESET"));
    const id = sessionWithThreadOnB("b-thread");
    await handleRateLimit(limitedTurn(id, employee({ fallback: [CLAUDE_B] }), engines).opts);

    expect(calls.map((call) => call.resume)).toEqual(["b-thread"]);
    expect(reg.getSession(id)!.engineSessions?.[accountB()]?.id).toBe("b-thread");
  });
});
