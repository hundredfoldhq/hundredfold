import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BETWEEN_TURNS_RETRY_MS, BetweenTurns, type SpendSource } from "../claude-between-turns.js";

/** Spend that no turn records is settled once, when the session is quiet and no turn is open. */

const T0 = 1_000_000;
const inConversation = (id: string, sessionId = "s"): SpendSource => ({ sessionId, transcriptPath: `/t/${id}.jsonl`, launch: {} });
const A = inConversation("a");
const B = inConversation("b");

describe("BetweenTurns", () => {
  let busy: boolean;
  let settled: Array<[string, number]>;
  let work: Promise<boolean> | boolean;
  let spend: BetweenTurns;
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const longQuiet = () => pass(30_000);

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    busy = false;
    settled = [];
    work = true;
    spend = new BetweenTurns({ busy: () => busy, settle: ({ transcriptPath }, since) => { settled.push([transcriptPath, since - T0]); return work; }, quietMs: 1_000 });
  });
  afterEach(() => { vi.useRealTimers(); });

  it("settles once the session has gone quiet, from when the work was first seen", async () => {
    spend.note(A);
    await pass(900);
    spend.note(A);
    await pass(900);
    expect(settled).toEqual([]);
    await longQuiet();
    expect(settled).toEqual([[A.transcriptPath, 0]]);
  });

  it("waits for a session still at work, and for its open turns", async () => {
    busy = true;
    spend.note(A);
    await longQuiet();
    spend.turnStarted("s");
    spend.turnStarted("s");
    spend.turnEnded("s"); // a second turn, refused because one is running
    busy = false;
    await longQuiet();
    expect(settled).toEqual([]);
    spend.turnEnded("s");
    await longQuiet();
    expect(settled).toHaveLength(1);
  });

  it("settles each conversation a session has left on its own", async () => {
    spend.note(A);
    await pass(10);
    spend.note(B);
    await longQuiet();
    expect(settled).toEqual([[A.transcriptPath, 0], [B.transcriptPath, 10]]);
  });

  describe("what a turn counted", () => {
    it("is left alone once it is recorded, and settled when it never is", async () => {
      spend.note(A);
      await pass(10);
      spend.countedByTurn(A, T0 + 5, { to: T0 + 10, recorded: () => true });
      await longQuiet();
      expect(settled).toEqual([]);
      spend.countedByTurn(A, T0 + 50, { to: T0 + 60, recorded: () => false });
      await longQuiet();
      expect(settled).toEqual([[A.transcriptPath, 50]]);
    });

    it("does not cover work seen after it was read", async () => {
      await pass(20);
      spend.note(A);
      spend.countedByTurn(A, T0, { to: T0 + 10, recorded: () => true });
      await longQuiet();
      expect(settled).toEqual([[A.transcriptPath, 10]]);
    });
  });

  it("makes a turn wait for a settlement of its session under way, and never runs two of one conversation at once", async () => {
    let finish!: (all: boolean) => void;
    work = new Promise((resolve) => { finish = resolve; });
    spend.note(A);
    await longQuiet();
    spend.note(A);
    await longQuiet();
    expect(settled).toHaveLength(1);
    let current = false;
    void spend.settled("s").then(() => { current = true; });
    await spend.settled("another");
    await pass(0);
    expect(current).toBe(false);
    finish(true);
    await longQuiet();
    expect(current).toBe(true);
    expect(settled).toHaveLength(2);
  });

  it("comes back to a request still unanswered at the next sign of work or when the process ends, not before", async () => {
    work = false;
    spend.note(A);
    await longQuiet();
    expect(settled).toHaveLength(1);
    work = Promise.resolve(false);
    spend.wake("s");
    await longQuiet();
    work = true;
    spend.note(A);
    await longQuiet();
    spend.wake("s");
    await longQuiet();
    expect(settled).toEqual([[A.transcriptPath, 0], [A.transcriptPath, 0], [A.transcriptPath, 0]]);
  });

  it("tries a settlement that failed again, after a while and at shutdown", async () => {
    let fail = true;
    spend = new BetweenTurns({ busy: () => false, settle: (_source, since) => { settled.push(["", since - T0]); if (fail) throw new Error("no disk"); return true; }, quietMs: 1_000 });
    spend.note(A);
    await pass(2_000);
    await pass(BETWEEN_TURNS_RETRY_MS);
    expect(settled).toHaveLength(2);
    fail = false;
    spend.settleAllNow();
    spend.settleAllNow();
    expect(settled).toEqual([["", 0], ["", 0], ["", 0]]);
  });

  it("settles everything at once for a shutdown, turns open or not", () => {
    busy = true;
    spend.turnStarted("s");
    spend.note(A);
    spend.note(inConversation("c", "another"));
    spend.settleAllNow();
    expect(settled).toHaveLength(2);
  });
});
