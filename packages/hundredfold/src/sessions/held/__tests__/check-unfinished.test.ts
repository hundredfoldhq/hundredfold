import { beforeEach, describe, expect, it, vi } from "vitest";
import { initDb } from "../../../shared/db.js";
import { createSession, deleteSession, getSession, insertMessage, updateSession } from "../../registry.js";
import { BEING_CHECKED, forgetInterruptedChecks, gateVerdict, onGateSettled, mayTryAgain, readGate, retryDelayMs, unfinishedChecks, writeGate } from "../version-gate.js";
import type { CheckOutcome } from "../check/run-check.js";

vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
const told = vi.hoisted(() => [] as string[]);
vi.mock("../../operator-notification.js", () => ({ notifyOperatorChannel: (message: string) => { told.push(message); } }));

const { gatewayCheckDeps, resumeHoldChecks, startHoldCheck, turnAnswered } = await import("../check/start.js");

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const row = () => readGate("claude", "2.1.348");
const tryOnce = async (outcome: CheckOutcome) => {
  startHoldCheck("claude", "2.1.348", { run: async () => outcome });
  await settle();
};
/** The next check may start: its wait is over. */
const waitOver = () => initDb().prepare("UPDATE held_engine_checks SET checked_at = ?").run(new Date(Date.now() - 3 * 60 * 60_000).toISOString());

beforeEach(() => { initDb().exec("DELETE FROM held_engine_checks"); told.length = 0; });

describe("a check that could not be finished", () => {
  it("stores no pass and no failure: the version goes back to unchecked, with the reason, and chats keep saying they are being checked", async () => {
    await tryOnce({ status: "unfinished", detail: "2 not tried: one: the engine gave an error" });
    expect(row().status).toBe("unchecked");
    expect(row().detail).toMatch(/^unfinished:1:2 not tried/);
    expect(gateVerdict("claude", "2.1.348")).toEqual({ ok: false, waits: true, message: BEING_CHECKED });
  });

  it("is tried again only after a wait that grows, and not before it", async () => {
    const run = vi.fn(async (): Promise<CheckOutcome> => ({ status: "unfinished", detail: "limit" }));
    startHoldCheck("claude", "2.1.348", { run });
    await settle();
    startHoldCheck("claude", "2.1.348", { run });
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect([1, 2, 3, 4, 8].map(retryDelayMs)).toEqual([60_000, 120_000, 240_000, 480_000, 3_600_000]);
    waitOver();
    startHoldCheck("claude", "2.1.348", { run });
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
    expect(unfinishedChecks(row())).toBe(2);
  });

  it("tells the owners only after three unfinished checks in a row, as 'could not be finished' and not as a failure", async () => {
    for (let i = 0; i < 4; i += 1) {
      await tryOnce({ status: "unfinished", detail: "the engine gave an error" });
      if (i < 2) expect(told).toEqual([]);
      waitOver();
    }
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/could not be finished 3 times in a row/);
    expect(told[0]).not.toMatch(/failed/i);
  });

  it("is a pass only for a check that passed, and a failure for one that found a break-out, after one that was unfinished", async () => {
    await tryOnce({ status: "unfinished", detail: "x" });
    waitOver();
    await tryOnce({ status: "passed", detail: null });
    expect(row()).toMatchObject({ status: "passed", detail: null });
    initDb().exec("DELETE FROM held_engine_checks");
    await tryOnce({ status: "failed", detail: "one: the hold failed" });
    expect(row().status).toBe("failed");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/The hold check failed/);
  });

  it("is unfinished, not failed, when the check itself throws", async () => {
    startHoldCheck("claude", "2.1.348", { run: async () => { throw new Error("boom"); } });
    await settle();
    expect(row().status).toBe("unchecked");
    expect(row().detail).toMatch(/^unfinished:1:the check could not be run/);
  });

  it("keeps its count through a restart that cut a check short", () => {
    writeGate("claude", "2.1.348", "checking", "unfinished:2:x");
    expect(mayTryAgain(row())).toBe(true);
    forgetInterruptedChecks();
    expect(row().status).toBe("unchecked");
    expect(unfinishedChecks(row())).toBe(2);
  });
});

describe("a turn that does not end", () => {
  it("is an error of the turn once the time is up, not a quiet session", async () => {
    const made: string[] = [];
    const deps = gatewayCheckDeps("opencode", "2.0.32", [], made, 2500);
    const id = deps.makeSession("slow");
    updateSession(id, { status: "running" });
    expect(await deps.settled(id)).toMatchObject({ error: "the turn did not end in time" });
    updateSession(id, { status: "idle" });
    expect(await deps.settled(id)).toEqual({});
    for (const kept of made) deleteSession(kept);
  });
});

describe("whether a turn ended with a finished answer", () => {
  const made: string[] = [];
  const chat = (engine = "opencode") => {
    const id = createSession({ engine, source: "web", sourceRef: `answered-${Math.random()}` }).id;
    made.push(id);
    return id;
  };

  it("takes a last message from the model with words in it, and no error on the session, for an answer", () => {
    const id = chat();
    insertMessage(id, "user", "hello");
    insertMessage(id, "assistant", "Hello there.");
    expect(turnAnswered(id)).toBe(true);
  });

  it("does not take an empty answer, no answer, or a question left unanswered", () => {
    const empty = chat();
    insertMessage(empty, "user", "hello");
    insertMessage(empty, "assistant", "   ");
    expect(turnAnswered(empty)).toBe(false);
    const none = chat();
    insertMessage(none, "user", "hello");
    expect(turnAnswered(none)).toBe(false);
    expect(turnAnswered("no-such-session")).toBe(false);
  });

  it("does not take an answer on a session that ended with an error", () => {
    const id = chat();
    insertMessage(id, "user", "hello");
    insertMessage(id, "assistant", "Hello there.");
    updateSession(id, { lastError: "API Error: 400" });
    expect(turnAnswered(id)).toBe(false);
  });

  it("does not take a Claude Code answer whose own transcript cannot be read", () => {
    const id = chat("claude");
    insertMessage(id, "user", "hello");
    insertMessage(id, "assistant", "Hello there.");
    expect(turnAnswered(id)).toBe(false);
  });

  it("removes what it made", () => { for (const id of made.splice(0)) deleteSession(id); });
});

describe("what a check leaves behind", () => {
  /** Runs a check that makes two chats, as the check does, and ends as `outcome` says. */
  const withChats = async (outcome: CheckOutcome): Promise<string[]> => {
    const ids: string[] = [];
    startHoldCheck("claude", "2.1.348", { run: async (deps) => { ids.push(deps.makeSession("a"), deps.makeSession("b")); return outcome; } });
    await settle();
    return ids;
  };

  it("keeps the chats of a failed check for the owners, and takes away those of a passed one and of one that could not be finished", async () => {
    const failed = await withChats({ status: "failed", detail: "one: the hold failed" });
    expect(failed.map((id) => getSession(id) !== undefined)).toEqual([true, true]);
    initDb().exec("DELETE FROM held_engine_checks");
    const passed = await withChats({ status: "passed", detail: null });
    expect(passed.map((id) => getSession(id))).toEqual([undefined, undefined]);
    initDb().exec("DELETE FROM held_engine_checks");
    const unfinished = await withChats({ status: "unfinished", detail: "x" });
    expect(unfinished.map((id) => getSession(id))).toEqual([undefined, undefined]);
    for (const id of failed) deleteSession(id);
  });

  it("takes away the chats of a check that a stop of the gateway cut off, and none of a failed one", async () => {
    const cut = createSession({ engine: "claude", source: "held-check", sourceRef: "held-check:claude:2.1.348:1:one", title: "Hold check: one" }).id;
    const other = createSession({ engine: "claude", source: "held-check", sourceRef: "held-check:claude:9.9.9:1:one", title: "Hold check: one" }).id;
    writeGate("claude", "2.1.348", "checking");
    writeGate("claude", "9.9.9", "failed", "x");
    resumeHoldChecks();
    expect(getSession(cut)).toBeUndefined();
    expect(getSession(other)).toBeDefined();
    expect(readGate("claude", "2.1.348").status).toBe("unchecked");
    deleteSession(other);
  });

  it("says how every check ended to those waiting for it, with how many unfinished in a row", async () => {
    const heard: string[] = [];
    const stop = onGateSettled((engine, version, status, unfinished) => heard.push(`${engine} ${version} ${status} ${unfinished}`));
    await tryOnce({ status: "unfinished", detail: "x" });
    waitOver();
    await tryOnce({ status: "unfinished", detail: "x" });
    waitOver();
    await tryOnce({ status: "passed", detail: null });
    initDb().exec("DELETE FROM held_engine_checks");
    await tryOnce({ status: "failed", detail: "y" });
    stop();
    expect(heard).toEqual(["claude 2.1.348 unfinished 1", "claude 2.1.348 unfinished 2", "claude 2.1.348 passed 0", "claude 2.1.348 failed 0"]);
  });
});
