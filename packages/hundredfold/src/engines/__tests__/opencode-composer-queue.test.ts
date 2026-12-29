import { describe, expect, it, vi } from "vitest";

/**
 * The composer's messages while a turn begins, or the terminal closes, in the middle of a read-back (opencode-interactive.ts).
 * The pool and the engine are stand-ins, so that both happen at a chosen moment.
 */

vi.mock("../../shared/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../opencode-scoped-session.js", () => ({ scopedOpencodeSpecFor: () => undefined, confinedScopedMcp: vi.fn() }));

import { OpencodeInteractiveEngine } from "../opencode-interactive.js";

function terminal(engineSessionId?: string) {
  const sent: string[] = [];
  const typed: string[] = [];
  const shown: string[] = [];
  const reads: Array<{ duringTurn: boolean; answer: () => void }> = [];
  let alive = false;
  let turnEnded = (_id: string): void => {};
  const pool = {
    onEngineSession: () => {}, onReleased: () => {}, onStarted: () => {}, release: () => {},
    readBackBeforeMessage: () => new Promise<void>((answer) => reads.push({ duringTurn: alive, answer })),
    promptAsync: async (_id: string, _session: string, text: string) => { sent.push(text); },
  };
  const work = { isAlive: () => alive, onServerTurnEnd: (listener: typeof turnEnded) => { turnEnded = listener; } };
  const view = new OpencodeInteractiveEngine(work as never, pool as never, { mode: () => "server" });
  const views = (view as unknown as { views: Map<string, unknown> }).views;
  views.set("s", { proc: { write: (text: string) => typed.push(text), kill: () => {}, pid: 1 }, server: {}, ...(engineSessionId ? { engineSessionId } : {}) });
  view.subscribeWithSnapshot("s", () => {}, (event) => shown.push(JSON.stringify(event))).start();
  return {
    sent, typed, shown, reads,
    type: (text: string) => view.writeStdin("s", text),
    beginTurn: () => { alive = true; },
    endTurn: () => { alive = false; turnEnded("s"); },
    close: () => { views.delete("s"); },
  };
}

/** Answers read-backs as they are asked, until there have been `count`. */
async function answer(t: ReturnType<typeof terminal>, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await vi.waitFor(() => expect(t.reads.length).toBeGreaterThan(i));
    t.reads[i]!.answer();
  }
}

describe("composer messages on their way when a turn begins", () => {
  it("keep the order they were typed in, one typed during the turn included, and the server is not asked under the turn", async () => {
    const t = terminal("ses_1");
    t.type("A");
    t.type("B");
    await vi.waitFor(() => expect(t.reads).toHaveLength(1));
    t.beginTurn();
    t.type("C");
    t.reads[0]!.answer();
    await vi.waitFor(() => expect(t.shown.filter((line) => line.includes("when the turn finishes"))).toHaveLength(3));
    expect(t.sent).toEqual([]);
    t.endTurn();
    await answer(t, 4);
    await vi.waitFor(() => expect(t.sent).toEqual(["A", "B", "C"]));
    expect(t.reads.map((read) => read.duringTurn)).toEqual([false, false, false, false]);
  });
});

describe("a composer message on its way when the terminal closes", () => {
  it("is reported as not sent when it could only have been typed into that terminal", async () => {
    const t = terminal();
    t.type("FIRST");
    await vi.waitFor(() => expect(t.reads).toHaveLength(1));
    t.close();
    t.reads[0]!.answer();
    await vi.waitFor(() => expect(t.shown.join()).toContain("could not send the prompt: the terminal was closed before it could be typed in"));
    expect(t.typed).toEqual([]);
  });

  it("is still sent when the opencode session is known", async () => {
    const t = terminal("ses_1");
    t.type("FIRST");
    await vi.waitFor(() => expect(t.reads).toHaveLength(1));
    t.close();
    t.reads[0]!.answer();
    await vi.waitFor(() => expect(t.sent).toEqual(["FIRST"]));
  });
});
