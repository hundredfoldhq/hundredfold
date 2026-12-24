import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineResult } from "../../shared/types.js";

/**
 * Auto-compaction through `runTurn` when the compaction does not succeed:
 * the message still runs, and a preemption ends the turn where it stands.
 */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));
// The login gates read this machine's real Claude state, which these
// auto-compaction tests are not about — and one of them reports a refused
// login on purpose, which the real watch would turn into a host-wide outage
// that then refuses every later turn's launch in this file.
vi.mock("../../shared/claude-profile-signin.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/claude-profile-signin.js")>()),
  verifyLocalClaudeProfile: () => undefined,
}));
vi.mock("../claude-auth-watch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude-auth-watch.js")>()),
  refuseClaudeLaunch: () => undefined,
  observeClaudeTurnOutcome: () => {},
}));

const { reg, isAutoCompacting, supersedeRunningTurn, readUnseenInterrupted, recordingEngine, recordingSurface, configWith, coldSession, runOne, answered, ENABLED, MINUTE } =
  await import("./helpers/auto-compact-harness.js");

describe("auto-compaction through runTurn: when it does not succeed", () => {
  beforeEach(async () => {
    const db = (await import("../../shared/db.js")).initDb();
    db.exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
  });
  it.each([
    ["an error", { sessionId: "", result: "", error: "PTY spawn failed" }, "PTY spawn failed"],
    ["no confirmation", { sessionId: "claude-thread-1", result: "" }, "the engine never confirmed a compaction"],
    ["a usage limit", { sessionId: "", result: "", error: "You've hit your usage limit · resets 3pm" }, "the engine is at its usage limit"],
  ])("still runs the message after a compaction that ends in %s", async (_label, compactionResult, reason) => {
    const sessionId = coldSession("claude", `web:ac-fail-${reason.length}`, 180_000, 30 * MINUTE);
    const { engine, calls } = recordingEngine("claude", async (_opts, call) => call === 1
      ? compactionResult as EngineResult
      : answered("claude-thread-1"));
    const { surface, seen } = recordingSurface();

    await runOne(engine, sessionId, "carry on", surface, configWith(ENABLED));

    expect(calls.map((c) => c.prompt)).toEqual([expect.stringMatching(/^\/compact /), "carry on"]);
    expect(seen.notices).toEqual([expect.stringContaining(reason)]);
    expect(seen.notices[0]).toContain("the next message runs on the full context");
    expect(seen.receipts[0]!.result).toBe("done");
    // A compaction that did not happen is not announced to a live view.
    expect(seen.compactions).toEqual([]);
  });

  it("compacts again on the retry after a login failure took both the compaction and the message", async () => {
    // The observed sequence: the session is cold, the engine's login has expired, so the
    // compaction fails and the message fails too. After re-login the retry must be treated
    // as the cold turn it still is, not as a warm one because the failed turn left a mark.
    const sessionId = coldSession("claude", "web:ac-login", 180_000, 30 * MINUTE);
    // As the interactive engine reports a refused login: its session id, one turn, an error.
    const loggedOut: EngineResult = { sessionId: "claude-thread-1", result: "", error: "Interactive turn failed: authentication_failed", numTurns: 1 };
    const failing = recordingEngine("claude", async () => loggedOut);
    const first = recordingSurface();

    await runOne(failing.engine, sessionId, "carry on", first.surface, configWith(ENABLED));

    expect(failing.calls.map((c) => c.prompt)).toEqual([expect.stringMatching(/^\/compact /), "carry on"]);
    expect(first.seen.notices).toEqual([expect.stringContaining("authentication_failed")]);
    expect(reg.getSession(sessionId)!.status).toBe("error");

    const loggedIn = recordingEngine("claude", async (_opts, call) => call === 1
      ? { sessionId: "claude-thread-1", result: "", compaction: { preTokens: 180_000, postTokens: 9_000 } }
      : answered("claude-thread-1"));
    const retry = recordingSurface();

    await runOne(loggedIn.engine, sessionId, "retry", retry.surface, configWith(ENABLED));

    expect(loggedIn.calls.map((c) => c.prompt)).toEqual([expect.stringMatching(/^\/compact /), "retry"]);
    expect(retry.seen.notices).toEqual([expect.stringContaining("Auto-compacted this cold session")]);
  });

  it("still runs the message when the engine throws during the compaction", async () => {
    const sessionId = coldSession("claude", "web:ac-throw", 180_000, 30 * MINUTE);
    const { engine, calls } = recordingEngine("claude", async (_opts, call) => {
      if (call === 1) throw new Error("boom");
      return answered("claude-thread-1");
    });
    const { surface, seen } = recordingSurface();

    await runOne(engine, sessionId, "carry on", surface, configWith(ENABLED));

    expect(calls.map((c) => c.prompt)).toEqual([expect.stringMatching(/^\/compact /), "carry on"]);
    expect(seen.notices).toEqual([expect.stringContaining("(boom)")]);
    expect(isAutoCompacting(sessionId)).toBe(false);
  });

  it("marks the session as auto-compacting only while the compaction runs", async () => {
    const sessionId = coldSession("claude", "web:ac-flag", 180_000, 30 * MINUTE);
    const during: boolean[] = [];
    const { engine } = recordingEngine("claude", async (_opts, call) => {
      during.push(isAutoCompacting(sessionId));
      return call === 1
        ? { sessionId: "claude-thread-1", result: "", compaction: { preTokens: 180_000 } }
        : answered("claude-thread-1");
    });

    await runOne(engine, sessionId, "carry on", recordingSurface().surface, configWith(ENABLED));

    expect(during).toEqual([true, false]);
  });

  it("a newer message that takes the turn mid-compaction ends it there, holding the prompt for the next turn", async () => {
    const sessionId = coldSession("claude", "web:ac-preempt", 180_000, 30 * MINUTE);
    const { engine, calls } = recordingEngine("claude", async () => {
      supersedeRunningTurn(reg.getSession(sessionId)!);
      return { sessionId: "", result: "", error: "Interrupted by a new message" };
    });
    const { surface, seen } = recordingSurface();

    await runOne(engine, sessionId, { prompt: "the original message", attachments: ["/files/app.log"] }, surface, configWith(ENABLED));

    expect(calls).toHaveLength(1);
    expect(seen.notices).toEqual([]);
    const settled = reg.getSession(sessionId)!;
    expect(settled.status).toBe("interrupted");
    expect(readUnseenInterrupted(settled)).toEqual([{ text: "the original message", attachments: ["/files/app.log"] }]);
  });

  it("does not tell the surface of a compaction a newer message cut off, even one the engine confirmed", async () => {
    const sessionId = coldSession("claude", "web:ac-preempt-told", 180_000, 30 * MINUTE);
    const { engine } = recordingEngine("claude", async () => {
      supersedeRunningTurn(reg.getSession(sessionId)!);
      return { sessionId: "claude-thread-1", result: "", compaction: { preTokens: 180_000, postTokens: 9_000 }, contextTokens: 9_000 };
    });
    const { surface, seen } = recordingSurface(sessionId);

    await runOne(engine, sessionId, "the original message", surface, configWith(ENABLED));

    expect(seen.compactions).toEqual([]);
  });

  it("a compaction refused because the conversation belongs to another account goes straight to a fresh conversation, with one notice", async () => {
    // The session's profile now signs in as another account than the one that
    // started its conversation: the cold /compact is refused at the resume.
    const { conversationOnAnotherAccountFailure } = await import("../../shared/process-start.js");
    const sessionId = coldSession("claude", "web:ac-other-account", 180_000, 30 * MINUTE);
    const { engine, calls } = recordingEngine("claude", async (opts, call) => call === 1
      ? { sessionId: "claude-thread-1", result: "", error: conversationOnAnotherAccountFailure("claude", opts.resumeSessionId!) }
      : answered("claude-thread-2", "answered afresh"));
    const { surface, seen } = recordingSurface();

    await runOne(engine, sessionId, "carry on", surface, configWith(ENABLED));

    // The compaction, then the message in a fresh conversation: no third run
    // that resumes the refused conversation only to be refused again.
    expect(calls).toHaveLength(2);
    expect(calls[0]!.prompt).toMatch(/^\/compact /);
    expect(calls[0]!.resumeSessionId).toBe("claude-thread-1");
    expect(calls[1]!.resumeSessionId).toBeUndefined();
    expect(calls[1]!.prompt).toMatch(/carry on$/);
    // One notice, and it says why. Not "didn't complete … runs on the full
    // context", which is not what happens next.
    expect(seen.notices).toHaveLength(1);
    expect(seen.notices[0]).toContain("another account");
    expect(seen.notices.some((n) => n.includes("didn't complete"))).toBe(false);
    expect(seen.receipts.map((r) => r.result)).toEqual(["answered afresh"]);

    const settled = reg.getSession(sessionId)!;
    expect(settled).toMatchObject({ status: "idle", lastError: null });
    expect(reg.getEngineSessionRef(settled, "claude").id).toBe("claude-thread-2");
  });

});
