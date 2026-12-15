import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BetweenTurns } from "../claude-between-turns.js";

/** Spend with no turn to count it is settled once, when the session is quiet and no turn is open. */

describe("BetweenTurns", () => {
  let busy: boolean;
  let settled: number[];
  let work: Promise<boolean> | boolean;
  let spend: BetweenTurns;
  const quiet = () => vi.advanceTimersByTimeAsync(1_000);

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    busy = false;
    settled = [];
    work = true;
    spend = new BetweenTurns({ busy: () => busy, settle: (_id, since) => { settled.push(since); return work; }, quietMs: 1_000 });
  });
  afterEach(() => { vi.useRealTimers(); });

  it("settles once the session has gone quiet, from when the work was first seen", async () => {
    spend.note("s");
    await vi.advanceTimersByTimeAsync(900);
    spend.note("s");
    await vi.advanceTimersByTimeAsync(900);
    expect(settled).toEqual([]);
    await quiet();
    await quiet();
    expect(settled).toEqual([1_000_000]);
  });

  it("waits for a session still at work", async () => {
    busy = true;
    spend.note("s");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toEqual([]);
    busy = false;
    await quiet();
    expect(settled).toHaveLength(1);
  });

  it("leaves it to an open turn, and settles only what that turn did not count", async () => {
    spend.note("s");
    spend.turnStarted("s");
    spend.turnStarted("s");
    spend.turnEnded("s", false); // a second turn, refused because one is running
    await vi.advanceTimersByTimeAsync(60_000);
    spend.settleNow("s");
    expect(settled).toEqual([]);
    spend.counted("s", Date.now());
    spend.turnEnded("s", false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toEqual([]);

    spend.turnStarted("s");
    const readAt = Date.now();
    await vi.advanceTimersByTimeAsync(10);
    spend.note("s"); // a follow-up that started while the turn's transcripts were read
    spend.counted("s", readAt);
    spend.turnEnded("s", false);
    await quiet();
    expect(settled).toHaveLength(1);
  });

  it("settles after a turn that left work running", async () => {
    spend.turnStarted("s");
    spend.turnEnded("s", true);
    await quiet();
    expect(settled).toHaveLength(1);
  });

  it("makes a turn wait for a settlement under way, and never runs two at once", async () => {
    let finish!: (all: boolean) => void;
    work = new Promise((resolve) => { finish = resolve; });
    spend.note("s");
    await quiet();
    spend.note("s");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toHaveLength(1);
    let current = false;
    void spend.settled("s").then(() => { current = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(current).toBe(false);
    finish(true);
    await quiet();
    expect(current).toBe(true);
    expect(settled).toHaveLength(2);
  });

  it("comes back to a request still unanswered at the next sign of work or when the process ends, not before", async () => {
    work = false;
    spend.note("s");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toEqual([1_000_000]);
    work = Promise.resolve(false);
    spend.arm("s");
    await vi.advanceTimersByTimeAsync(60_000);
    work = true;
    spend.note("s");
    await vi.advanceTimersByTimeAsync(60_000);
    spend.arm("s");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toEqual([1_000_000, 1_000_000, 1_000_000]);
  });

  it("settles everything pending at once for a shutdown, and survives a settlement that fails", () => {
    spend = new BetweenTurns({ busy: () => true, settle: (id, since) => { settled.push(since); if (id === "a") throw new Error("no disk"); return true; } });
    spend.note("a");
    spend.note("b");
    spend.settleAllNow();
    expect(settled).toHaveLength(2);
  });
});
