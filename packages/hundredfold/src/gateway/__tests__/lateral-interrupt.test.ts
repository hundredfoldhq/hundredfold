import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  createChild,
  createParent,
  dbModule,
  eventually,
  makeContext,
  queueModule,
  registry,
  resetCallbackState,
  type ApiContext,
} from "./helpers/callback-harness.js";
import { makeResponse } from "./helpers/callback-requests.js";
import {
  CALLER_SESSION_CAPABILITY_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  TOOL_CALL_HEADER_VALUE,
  ensureSessionCapability,
} from "../../mcp/identity.js";
import { USER_MESSAGE_INTERRUPTION_REASON } from "../../sessions/interruption-reasons.js";
import { LATERAL_SILENT_AFTER_MS, LATERAL_STALL_AFTER_MS, sweepLateralSends } from "../lateral-send-watch.js";
import { stopSession } from "../session-stop.js";
import { foldParkedLateralSends } from "../../sessions/queued-send-supersede.js";
import { recoverStaleQueueItems } from "../../sessions/queue-item-registry.js";
import * as completion from "../../sessions/turn/completion.js";
import { noticeTargetSessionId } from "../../sessions/turn-requester.js";
import type { BoundaryInterruptibleEngine, EngineRunOpts, InterruptibleEngine, SteerableEngine, SteerOutcome, ToolBoundaryOutcome } from "../../shared/types.js";

/**
 * A `send_to_session` that asks to interrupt cuts the target's running turn
 * short, between two tool calls, and the target reads it, with what was parked
 * ahead of it, as its next turn. These drive the real route, real SQLite and a
 * real SessionQueue; only the engine is a stub, whose turn blocks until the
 * route's abort ends it, as a real server's does.
 */

beforeEach(resetCallbackState);
afterEach(() => vi.restoreAllMocks());

interface Stub {
  engine: BoundaryInterruptibleEngine;
  prompts: string[];
  /** What each call to `interruptAtToolBoundary` was given. */
  aborts: Array<{ reason: string; waitMs: number }>;
  /** Ends the running turn as the target finishing it on its own. */
  finish: () => void;
  /**
   * For a `waiting` answer: the call in flight reaches its boundary now, while
   * the turn is still running. Asks the armed `beforeAbort` as a real engine
   * does, and returns its answer; the abort itself lands on `finish()`.
   */
  reachBoundary: () => boolean;
}

/** A target mid-turn; `outcome` is what its engine answers a request to stop at a boundary. */
function boundaryEngine(outcome: ToolBoundaryOutcome): Stub {
  const prompts: string[] = [];
  const aborts: Stub["aborts"] = [];
  let armed: (() => boolean) | undefined;
  let endTurn!: () => void;
  const running = new Promise<void>((resolve) => { endTurn = resolve; });
  const engine: BoundaryInterruptibleEngine = {
    name: "stub",
    run: async (opts: EngineRunOpts) => {
      prompts.push(opts.prompt);
      if (prompts.length === 1) await running;
      return { sessionId: "stub", result: "acknowledged" };
    },
    isAlive: () => prompts.length === 1,
    kill: () => endTurn(),
    killAll: () => undefined,
    killIdle: () => undefined,
    interruptAtToolBoundary: async (_id, reason, opts) => {
      aborts.push({ reason, waitMs: opts.waitMs });
      if (outcome === "interrupted") {
        if (opts.beforeAbort && !opts.beforeAbort()) return "over";
        endTurn();
      }
      if (outcome === "waiting") armed = opts.beforeAbort ?? (() => true);
      return outcome;
    },
  };
  const reachBoundary = () => {
    if (!armed) throw new Error("no abort is armed");
    const go = armed;
    armed = undefined;
    return go();
  };
  return { engine, prompts, aborts, finish: () => endTurn(), reachBoundary };
}

async function post(context: ApiContext, sessionId: string, body: unknown, headers: Record<string, string> = {}) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST",
    url: `/api/sessions/${sessionId}/message`,
    headers: { host: "gateway.test", authorization: "Bearer test-token", "content-type": "application/json", ...headers },
  });
  const captured = makeResponse();
  await api.handleApiRequest(req as never, captured.res, context);
  return captured;
}

function toolHeaders(callerSessionId: string): Record<string, string> {
  return {
    [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
    [CALLER_SESSION_HEADER]: callerSessionId,
    [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(callerSessionId),
  };
}

function queueRows(sessionId: string): Array<{ id: string; status: string }> {
  return dbModule.initDb()
    .prepare("SELECT id, status FROM queue_items WHERE session_id = ? ORDER BY position ASC, created_at ASC, rowid ASC")
    .all(sessionId) as Array<{ id: string; status: string }>;
}

async function busyTarget(suffix: string, outcome: ToolBoundaryOutcome = "interrupted") {
  const stub = boundaryEngine(outcome);
  const events: Array<{ event: string; data: unknown }> = [];
  const queue = new queueModule.SessionQueue();
  const context = makeContext(stub.engine, queue, events);
  // The caller is the target's parent: the session its running turn reports to.
  const caller = createParent(`interrupt-${suffix}-caller`);
  const target = createChild(caller.id, `interrupt-${suffix}-target`);
  // The parent asks for the long turn: an operator-started turn could not be cut (see "who may cut a turn").
  await post(context, target.id, { message: "start a long turn" }, toolHeaders(caller.id));
  await eventually(() => expect(stub.prompts).toHaveLength(1));
  return { ...stub, queue, context, events, target, caller };
}

describe("a send that asks to interrupt", () => {
  it("cuts the turn at a boundary and tells the sender; the target reads what was parked, then the message, as one turn", async () => {
    const { prompts, aborts, queue, context, events, target, caller } = await busyTarget("one-turn");

    await post(context, target.id, { message: "first correction" }, toolHeaders(caller.id));
    await post(context, target.id, { message: "second correction" }, toolHeaders(caller.id));
    const urgent = await post(context, target.id, { message: "stop, do X instead", interrupt: true }, toolHeaders(caller.id));

    expect(urgent.status).toBe(200);
    expect(urgent.body).toMatchObject({ status: "queued", targetRunning: true, interrupt: "interrupted", queuedFromYou: 1 });
    expect(aborts).toHaveLength(1);
    expect(aborts[0].reason).toBe(USER_MESSAGE_INTERRUPTION_REASON);
    expect(aborts[0].waitMs).toBeLessThanOrEqual(5_000);
    expect(events).toContainEqual({ event: "session:interrupted", data: expect.objectContaining({ sessionId: target.id }) });

    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(2);
    });
    // One turn, in send order; nothing is read twice.
    const resumed = prompts[1];
    expect(resumed.indexOf("first correction")).toBeGreaterThan(-1);
    expect(resumed.indexOf("first correction")).toBeLessThan(resumed.indexOf("second correction"));
    expect(resumed.indexOf("second correction")).toBeLessThan(resumed.indexOf("stop, do X instead"));
    const statuses = queueRows(target.id).map((row) => row.status);
    expect(statuses.filter((status) => status === "cancelled")).toHaveLength(2);
    expect(statuses.filter((status) => status === "completed")).toHaveLength(2);
    // Each message was sent, so each keeps its bubble in the transcript (the parent's opening one too).
    expect(registry.getMessages(target.id).filter((m) => m.role === "notification")).toHaveLength(4);
  });

  it("leaves the turn alone, and the message queued, when the target's queue is paused", async () => {
    const { prompts, aborts, queue, context, target, caller } = await busyTarget("paused");
    queue.pauseQueue(target.sessionKey);

    const urgent = await post(context, target.id, { message: "stop, do X instead", interrupt: true }, toolHeaders(caller.id));

    expect(urgent.body).toMatchObject({ status: "queued", targetRunning: true, interrupt: "held" });
    expect(aborts).toHaveLength(0);
    expect(prompts).toHaveLength(1);
  });

  it("says `waiting` when a call in flight outlasts the wait, and the message stays queued behind the turn", async () => {
    const { prompts, aborts, queue, context, finish, target, caller } = await busyTarget("waiting", "waiting");

    const urgent = await post(context, target.id, { message: "stop, do X instead", interrupt: true }, toolHeaders(caller.id));

    expect(urgent.body).toMatchObject({ status: "queued", interrupt: "waiting" });
    expect(aborts).toHaveLength(1);
    expect(prompts).toHaveLength(1);
    finish();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(2);
    });
    expect(prompts[1]).toContain("stop, do X instead");
  });

  it("is refused for a value that is not true or false", async () => {
    const { aborts, context, target, caller } = await busyTarget("bad-value");

    const refused = await post(context, target.id, { message: "stop", interrupt: "now" }, toolHeaders(caller.id));

    expect(refused.status).toBe(400);
    expect(aborts).toHaveLength(0);
  });
});

describe("what is folded into the cut turn", () => {
  it("is the interrupting sender's own parked sends only: another session's message keeps its own turn", async () => {
    const { prompts, queue, context, target, caller } = await busyTarget("two-senders");
    const other = createParent("interrupt-two-senders-other");

    await post(context, target.id, { message: "A says: use plan alpha" }, toolHeaders(other.id));
    await post(context, target.id, { message: "B says: first" }, toolHeaders(caller.id));
    await post(context, target.id, { message: "B says: urgent", interrupt: true }, toolHeaders(caller.id));

    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(3);
    });
    expect(prompts[1]).toContain("A says: use plan alpha");
    expect(prompts[1]).not.toContain("B says");
    expect(prompts[2].indexOf("B says: first")).toBeLessThan(prompts[2].indexOf("B says: urgent"));
    expect(prompts[2]).not.toContain("A says");
  });

  it("cannot be taken back once folded: replacing the interrupting send then reads every folded send, and another sender's", async () => {
    // `waiting`, then the boundary arrives while the turn is still running: the fold happens, and before the
    // abort lands the interrupting sender tries to replace its send, which now carries its earlier one too.
    const { prompts, queue, events, context, finish, reachBoundary, target, caller } = await busyTarget("supersede", "waiting");
    const other = createParent("interrupt-supersede-other");

    await post(context, target.id, { message: "A says: use plan alpha" }, toolHeaders(other.id));
    await post(context, target.id, { message: "B says: first" }, toolHeaders(caller.id));
    const urgent = await post(context, target.id, { message: "B says: urgent", interrupt: true }, toolHeaders(caller.id));
    expect(urgent.body).toMatchObject({ interrupt: "waiting" });

    expect(reachBoundary()).toBe(true);
    expect(events).toContainEqual({ event: "session:interrupted", data: expect.objectContaining({ sessionId: target.id }) });
    const replaced = await post(context, target.id, { message: "B says: never mind", supersedes: (urgent.body as { queueItemId: string }).queueItemId }, toolHeaders(caller.id));
    expect(replaced.body).toMatchObject({ superseded: "too-late" });
    finish();

    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts.join("\n")).toContain("B says: never mind");
    });
    const read = prompts.join("\n");
    expect(read).toContain("A says: use plan alpha");
    expect(read).toContain("B says: first");
    expect(read).toContain("B says: urgent");
  });

  it("is not done, and the turn is not cut, when the interrupting send was withdrawn before the boundary", async () => {
    const { prompts, queue, events, context, reachBoundary, finish, target, caller } = await busyTarget("withdrawn", "waiting");

    const urgent = await post(context, target.id, { message: "B says: urgent", interrupt: true }, toolHeaders(caller.id));
    expect(urgent.body).toMatchObject({ interrupt: "waiting" });
    const replaced = await post(context, target.id, { message: "B says: never mind", supersedes: (urgent.body as { queueItemId: string }).queueItemId }, toolHeaders(caller.id));
    expect(replaced.body).toMatchObject({ superseded: "withdrawn" });

    expect(reachBoundary()).toBe(false);
    expect(events.filter((e) => e.event === "session:interrupted")).toHaveLength(0);
    expect(prompts).toHaveLength(1);
    expect(queue.isRunning(target.sessionKey)).toBe(true);
    // The turn runs to its own end and the replacement is read after it, in a turn of its own.
    finish();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(2);
    });
    expect(prompts[1]).toContain("B says: never mind");
    expect(prompts[1]).not.toContain("B says: urgent");
  });

  it("is nothing when the engine cannot cut the turn: one turn per message, as before", async () => {
    const stub = boundaryEngine("unsupported");
    const queue = new queueModule.SessionQueue();
    const context = makeContext(stub.engine, queue, []);
    const caller = createParent("interrupt-no-fold-caller");
    const target = createChild(caller.id, "interrupt-no-fold-target");
    await post(context, target.id, { message: "start a long turn" }, toolHeaders(caller.id));
    await eventually(() => expect(stub.prompts).toHaveLength(1));

    await post(context, target.id, { message: "first" }, toolHeaders(caller.id));
    await post(context, target.id, { message: "second", interrupt: true }, toolHeaders(caller.id));
    stub.finish();

    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(stub.prompts).toHaveLength(3);
    });
    expect(stub.prompts[1]).toContain("first");
    expect(stub.prompts[1]).not.toContain("second");
  });
});

describe("a send that asks to interrupt and repeats a queued message", () => {
  it("acts on the message already queued and reports the interrupt", async () => {
    const { prompts, aborts, queue, context, target, caller } = await busyTarget("duplicate");

    await post(context, target.id, { message: "same words" }, toolHeaders(caller.id));
    const again = await post(context, target.id, { message: "same words", interrupt: true }, toolHeaders(caller.id));

    expect(again.body).toMatchObject({ status: "duplicate", interrupt: "interrupted" });
    expect(aborts).toHaveLength(1);
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(2);
    });
    expect(prompts[1]).toContain("same words");
  });

  it("says why when it could not, rather than staying silent", async () => {
    const { aborts, context, target, caller } = await busyTarget("duplicate-held");
    await post(context, target.id, { message: "same words" }, toolHeaders(caller.id));
    const queueModulePause = (context as unknown as { sessionManager: { getQueue: () => { pauseQueue: (k: string) => void } } }).sessionManager.getQueue();
    queueModulePause.pauseQueue(target.sessionKey);

    const again = await post(context, target.id, { message: "same words", interrupt: true }, toolHeaders(caller.id));

    expect(again.body).toMatchObject({ status: "duplicate", interrupt: "held" });
    expect(aborts).toHaveLength(0);
  });
});

describe("who may cut a turn", () => {
  it("is refused for a sibling: the turn stays the parent's, and the parent still gets its notice", async () => {
    const settled: Array<{ outcome: string; notifies: boolean; noticeTo: string | null }> = [];
    const settle = completion.settleTurn;
    vi.spyOn(completion, "settleTurn").mockImplementation(async (input) => {
      settled.push({ outcome: input.outcome, notifies: input.notifyParent !== false, noticeTo: noticeTargetSessionId(registry.getSession(input.sessionId)!) });
      return await settle(input);
    });
    const { prompts, aborts, queue, events, context, finish, target, caller } = await busyTarget("sibling");
    const sibling = createChild(caller.id, "interrupt-sibling-other");

    const urgent = await post(context, target.id, { message: "sibling says: stop", interrupt: true }, toolHeaders(sibling.id));

    expect(urgent.body).toMatchObject({ status: "queued", targetRunning: true, interrupt: "refused" });
    expect(aborts).toHaveLength(0);
    expect(events.filter((e) => e.event === "session:interrupted")).toHaveLength(0);
    expect(prompts).toHaveLength(1);
    finish();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(2);
    });
    // The parent's turn ran to its end, and its notice went to the parent.
    expect(settled[0]).toEqual({ outcome: "succeeded", notifies: true, noticeTo: caller.id });
  });

  it("is refused for a child cutting its parent's turn", async () => {
    const { aborts, context, target } = await busyTarget("upward");
    const grandchild = createChild(target.id, "interrupt-upward-child");

    const urgent = await post(context, target.id, { message: "child says: stop", interrupt: true }, toolHeaders(grandchild.id));

    expect(urgent.body).toMatchObject({ interrupt: "refused" });
    expect(aborts).toHaveLength(0);
  });

  it("is refused for any session when the turn reports to nobody", async () => {
    const stub = boundaryEngine("interrupted");
    const context = makeContext(stub.engine, new queueModule.SessionQueue(), []);
    const target = createParent("interrupt-top-target");
    const peer = createParent("interrupt-top-peer");
    await post(context, target.id, { message: "start a long turn" });
    await eventually(() => expect(stub.prompts).toHaveLength(1));

    const urgent = await post(context, target.id, { message: "peer says: stop", interrupt: true }, toolHeaders(peer.id));

    expect(urgent.body).toMatchObject({ interrupt: "refused" });
    expect(stub.aborts).toHaveLength(0);
    stub.finish();
  });

  it("is refused for the parent when the operator started the turn in the child's chat", async () => {
    const stub = boundaryEngine("interrupted");
    const events: Array<{ event: string; data: unknown }> = [];
    const context = makeContext(stub.engine, new queueModule.SessionQueue(), events);
    const caller = createParent("interrupt-operator-turn-caller");
    const target = createChild(caller.id, "interrupt-operator-turn-target");
    await post(context, target.id, { message: "operator asks something" });
    await eventually(() => expect(stub.prompts).toHaveLength(1));

    const urgent = await post(context, target.id, { message: "parent says: stop", interrupt: true }, toolHeaders(caller.id));

    expect(urgent.body).toMatchObject({ interrupt: "refused" });
    expect(stub.aborts).toHaveLength(0);
    expect(events.filter((e) => e.event === "session:interrupted")).toHaveLength(0);
    stub.finish();
  });

  it("says `reading`, and cuts nothing, for a repeat of the message the running turn is reading", async () => {
    const stub = boundaryEngine("interrupted");
    const context = makeContext(stub.engine, new queueModule.SessionQueue(), []);
    const caller = createParent("interrupt-reading-caller");
    const target = createChild(caller.id, "interrupt-reading-target");
    await post(context, target.id, { message: "same words" }, toolHeaders(caller.id));
    await eventually(() => expect(stub.prompts).toHaveLength(1));

    const again = await post(context, target.id, { message: "same words", interrupt: true }, toolHeaders(caller.id));

    expect(again.body).toMatchObject({ status: "duplicate", interrupt: "reading" });
    expect(stub.aborts).toHaveLength(0);
    stub.finish();
  });
});

describe("a send that does not ask to interrupt", () => {
  it("queues behind the running turn exactly as before, whatever the engine could do", async () => {
    const { prompts, aborts, queue, context, finish, target, caller } = await busyTarget("plain");

    const plain = await post(context, target.id, { message: "when you get a moment" }, toolHeaders(caller.id));
    const falsy = await post(context, target.id, { message: "or this", interrupt: false }, toolHeaders(caller.id));

    expect(plain.body).toMatchObject({ status: "queued", targetRunning: true, queuedFromYou: 1 });
    expect(plain.body).not.toHaveProperty("interrupt");
    expect(falsy.body).not.toHaveProperty("interrupt");
    expect(aborts).toHaveLength(0);
    expect(prompts).toHaveLength(1);
    finish();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(3);
    });
    // One turn each, in order: nothing was folded.
    expect(prompts[1]).toContain("when you get a moment");
    expect(prompts[2]).toContain("or this");
  });

  it("is not made to interrupt by a notice that names `interrupt` in its body without a session behind it", async () => {
    const { aborts, context, target } = await busyTarget("notice");

    await post(context, target.id, { message: "child finished", role: "notification", interrupt: true });

    expect(aborts).toHaveLength(0);
  });
});

describe("an engine that cannot stop at a boundary", () => {
  it("leaves the message queued and says so", async () => {
    const prompts: string[] = [];
    let endTurn!: () => void;
    const running = new Promise<void>((resolve) => { endTurn = resolve; });
    const plain: InterruptibleEngine = {
      name: "stub",
      run: async (opts: EngineRunOpts) => {
        prompts.push(opts.prompt);
        if (prompts.length === 1) await running;
        return { sessionId: "stub", result: "acknowledged" };
      },
      isAlive: () => prompts.length === 1,
      kill: () => endTurn(),
      killAll: () => undefined,
      killIdle: () => undefined,
    };
    const context = makeContext(plain, new queueModule.SessionQueue(), []);
    const target = createParent("interrupt-plain-engine-target");
    const caller = createParent("interrupt-plain-engine-caller");
    await post(context, target.id, { message: "start a long turn" });
    await eventually(() => expect(prompts).toHaveLength(1));

    const urgent = await post(context, target.id, { message: "stop, do X instead", interrupt: true }, toolHeaders(caller.id));

    expect(urgent.body).toMatchObject({ status: "queued", targetRunning: true, interrupt: "unsupported" });
    expect(prompts).toHaveLength(1);
    endTurn();
  });
});

/** A target mid-turn on an engine that can also take a message into the running turn. `settle` says how the hand-over ended. */
async function joinableTarget(suffix: string, cut: ToolBoundaryOutcome = "interrupted") {
  const stub = boundaryEngine(cut);
  const steered: string[] = [];
  const settles: Array<(outcome: SteerOutcome) => void> = [];
  const state = { canSteer: true };
  const engine: BoundaryInterruptibleEngine & SteerableEngine = {
    ...stub.engine,
    canSteer: () => state.canSteer && stub.prompts.length === 1,
    steer: async (_id, prompt) => {
      steered.push(prompt);
      return await new Promise<SteerOutcome>((resolve) => { settles.push(resolve); });
    },
  };
  const notices: Array<{ outcome: string; notifies: boolean; noticeTo: string | null }> = [];
  const settle = completion.settleTurn;
  vi.spyOn(completion, "settleTurn").mockImplementation(async (input) => {
    notices.push({ outcome: input.outcome, notifies: input.notifyParent !== false, noticeTo: noticeTargetSessionId(registry.getSession(input.sessionId)!) });
    return await settle(input);
  });
  const events: Array<{ event: string; data: unknown }> = [];
  const queue = new queueModule.SessionQueue();
  const context = makeContext(engine, queue, events);
  const waiter = createParent(`join-${suffix}-waiter`);
  const target = createChild(waiter.id, `join-${suffix}-target`);
  const stranger = createParent(`join-${suffix}-stranger`);
  await post(context, target.id, { message: "start a long turn" }, toolHeaders(waiter.id));
  await eventually(() => expect(stub.prompts).toHaveLength(1));
  const idle = async () => await eventually(() => expect(queue.isRunning(target.sessionKey)).toBe(false));
  /** Send as `from`, and settle the hand-over once the engine has it. */
  const sendAndSettle = async (from: { id: string }, message: string, outcome: SteerOutcome) => {
    const sent = post(context, target.id, { message, interrupt: true }, toolHeaders(from.id));
    await eventually(() => expect(steered).toHaveLength(settles.length));
    await eventually(() => expect(steered.at(-1)).toContain(message));
    settles.at(-1)!(outcome);
    return await sent;
  };
  return { ...stub, engine, state, steered, settles, notices, events, queue, context, waiter, target, stranger, idle, sendAndSettle };
}

describe("a send from a session the turn does not report to", () => {
  it("joins the running turn: nothing is cut, it is read once, and the turn's notice still goes to whoever waits on it", async () => {
    const t = await joinableTarget("stranger");

    const sent = await t.sendAndSettle(t.stranger, "the plan changed", "steered");

    expect(sent.body).toMatchObject({ status: "queued", targetRunning: true, interrupt: "joined" });
    expect(t.steered[0]).toContain("carry on with that turn");
    expect(t.aborts).toHaveLength(0);
    expect(t.events.filter((e) => e.event === "session:interrupted")).toHaveLength(0);
    expect(t.queue.isRunning(t.target.sessionKey)).toBe(true);
    t.finish();
    await t.idle();
    expect(t.prompts).toHaveLength(1);
    expect(t.notices).toEqual([{ outcome: "succeeded", notifies: true, noticeTo: t.waiter.id }]);
  });

  it("takes the sender's earlier parked messages in with it, in send order, and nobody else's", async () => {
    const t = await joinableTarget("fold");
    const other = createParent("join-fold-other");
    await post(t.context, t.target.id, { message: "A: use plan one" }, toolHeaders(t.stranger.id));
    await post(t.context, t.target.id, { message: "B: unrelated" }, toolHeaders(other.id));

    await t.sendAndSettle(t.stranger, "A: use plan two", "steered");

    expect(t.steered[0].indexOf("A: use plan one")).toBeGreaterThan(-1);
    expect(t.steered[0].indexOf("A: use plan one")).toBeLessThan(t.steered[0].indexOf("A: use plan two"));
    expect(t.steered[0]).not.toContain("B: unrelated");
    t.finish();
    await t.idle();
    expect(t.prompts).toHaveLength(2);
    expect(t.prompts[1]).toContain("B: unrelated");
    expect(t.prompts[1]).not.toContain("A: use plan");
  });

  it("runs as a turn of its own, once, when the running turn gave it back", async () => {
    const t = await joinableTarget("withdrawn");

    const sent = await t.sendAndSettle(t.stranger, "too late for this turn", "withdrawn");

    expect(sent.body).toMatchObject({ status: "queued", interrupt: "refused" });
    t.finish();
    await t.idle();
    expect(t.prompts).toHaveLength(2);
    expect(t.prompts[1]).toContain("too late for this turn");
  });

  it("is told it was not read during the turn when that ended first, and it is not run again: the engine reads it next", async () => {
    const t = await joinableTarget("next-turn");

    const sent = await t.sendAndSettle(t.stranger, "just too late", "next-turn");

    expect(sent.body).toMatchObject({ status: "queued", interrupt: "next-turn" });
    t.finish();
    await t.idle();
    expect(t.prompts).toHaveLength(1);
  });

  it("is told `joining` while a call is still running; until then it can be neither replaced, folded nor handed over twice", async () => {
    const t = await joinableTarget("joining");
    const first = await post(t.context, t.target.id, { message: "first word", interrupt: true }, toolHeaders(t.stranger.id));
    expect(first.body).toMatchObject({ status: "queued", interrupt: "joining" });

    const repeat = post(t.context, t.target.id, { message: "first word", interrupt: true }, toolHeaders(t.stranger.id));
    const replacing = await post(t.context, t.target.id, { message: "second word", supersedes: (first.body as { queueItemId: string }).queueItemId }, toolHeaders(t.stranger.id));
    expect(replacing.body).toMatchObject({ superseded: "too-late" });
    expect(t.steered).toHaveLength(1);

    t.settles[0]("steered");
    expect((await repeat).body).toMatchObject({ status: "duplicate", interrupt: "joined" });
    await t.sendAndSettle(t.stranger, "third word", "steered");
    expect(t.steered).toHaveLength(2);
    expect(t.steered[1]).toContain("second word");
    expect(t.steered[1]).not.toContain("first word");
    t.finish();
    await t.idle();
    expect(t.prompts).toHaveLength(1);
  }, 15_000);

  it("is not told a retried message was read during the turn when the engine read it after", async () => {
    const t = await joinableTarget("retry-next");
    const body = { message: "just too late", interrupt: true, idempotencyKey: "k1" };
    const sent = post(t.context, t.target.id, body, toolHeaders(t.stranger.id));
    await eventually(() => expect(t.steered).toHaveLength(1));
    t.settles[0]("next-turn");
    expect((await sent).body).toMatchObject({ interrupt: "next-turn" });

    expect((await post(t.context, t.target.id, body, toolHeaders(t.stranger.id))).body).toMatchObject({ status: "duplicate", interrupt: "already-read" });
    expect(t.steered).toHaveLength(1);
    t.finish();
    await t.idle();
  });

  it("is told a retried message was read when it went in with a later one", async () => {
    const t = await joinableTarget("retry-folded");
    const earlier = { message: "use plan one", idempotencyKey: "k1" };
    await post(t.context, t.target.id, earlier, toolHeaders(t.stranger.id));
    const later = post(t.context, t.target.id, { message: "use plan two", interrupt: true }, toolHeaders(t.stranger.id));
    await eventually(() => expect(t.steered).toHaveLength(1));
    const retry = () => post(t.context, t.target.id, { ...earlier, interrupt: true }, toolHeaders(t.stranger.id));
    expect((await retry()).body).toMatchObject({ status: "duplicate", interrupt: "joining" });
    t.settles[0]("steered");
    await later;

    expect((await retry()).body).toMatchObject({ status: "duplicate", interrupt: "already-read" });
    expect(t.steered).toHaveLength(1);
    t.finish();
    await t.idle();
    expect(t.prompts).toHaveLength(1);
  }, 15_000);

  it("does not reach a turn the operator started", async () => {
    const t = await joinableTarget("operator");
    registry.updateSession(t.target.id, { attemptOperatorTurn: true });

    const sent = await post(t.context, t.target.id, { message: "stop", interrupt: true }, toolHeaders(t.stranger.id));

    expect(sent.body).toMatchObject({ interrupt: "refused" });
    expect(t.steered).toHaveLength(0);
    expect(t.aborts).toHaveLength(0);
    t.finish();
    await t.idle();
    expect(t.prompts[1]).toContain("stop");
  });

  it("waits for the turn to end, unfolded, when the turn cannot take a message", async () => {
    const t = await joinableTarget("cannot");
    t.state.canSteer = false;
    await post(t.context, t.target.id, { message: "one" }, toolHeaders(t.stranger.id));

    const sent = await post(t.context, t.target.id, { message: "two", interrupt: true }, toolHeaders(t.stranger.id));

    expect(sent.body).toMatchObject({ interrupt: "refused" });
    t.finish();
    await t.idle();
    expect(t.prompts).toHaveLength(3);
  });

  it("queues without `interrupt`, whatever the engine could take", async () => {
    const t = await joinableTarget("plain");

    const sent = await post(t.context, t.target.id, { message: "no hurry" }, toolHeaders(t.stranger.id));

    expect(sent.body).not.toHaveProperty("interrupt");
    expect(t.steered).toHaveLength(0);
    t.finish();
    await t.idle();
    expect(t.prompts[1]).toContain("no hurry");
  });
});

describe("a send from the session the turn reports to", () => {
  it("still cuts the turn where the engine can", async () => {
    const t = await joinableTarget("waiter-cut");

    const sent = await post(t.context, t.target.id, { message: "do X instead", interrupt: true }, toolHeaders(t.waiter.id));

    expect(sent.body).toMatchObject({ interrupt: "interrupted" });
    expect(t.steered).toHaveLength(0);
    await t.idle();
  });

  it("joins the turn where the engine cannot cut it, and is not to be answered ahead of the turn's own notice", async () => {
    const t = await joinableTarget("waiter-join", "unsupported");

    const body = { message: "do X as well", interrupt: true, idempotencyKey: "k1" };
    const pending = post(t.context, t.target.id, body, toolHeaders(t.waiter.id));
    await eventually(() => expect(t.steered).toHaveLength(1));
    t.settles[0]("steered");
    const sent = await pending;

    expect(sent.body).toMatchObject({ interrupt: "joined" });
    // A retry has nothing left to cut or join.
    expect((await post(t.context, t.target.id, body, toolHeaders(t.waiter.id))).body).toMatchObject({ status: "duplicate", interrupt: "already-read" });
    expect(t.steered[0]).toContain("do not message it separately");
    t.finish();
    await t.idle();
    expect(t.notices).toEqual([{ outcome: "succeeded", notifies: true, noticeTo: t.waiter.id }]);
  });
});

/** The notices a session was sent about its own messages, as their text. */
function noticesTo(sessionId: string): string[] {
  return (dbModule.initDb()
    .prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'lateral-send-stalled' ORDER BY rowid")
    .pluck().all(sessionId) as string[]).map((payload) => (JSON.parse(payload) as { message: string }).message);
}

describe("a send that asked to interrupt and is still unread", () => {
  const later = () => ({ now: Date.now() + LATERAL_STALL_AFTER_MS + 60_000 });

  it("is reported to its sender although the target's turn looks busy, once", async () => {
    const { context, target, caller, finish } = await busyTarget("unread", "waiting");
    const sent = await post(context, target.id, { message: "stop, do X instead", interrupt: true }, toolHeaders(caller.id));
    expect(sent.body).toMatchObject({ interrupt: "waiting" });

    expect(sweepLateralSends(context, later()).reported).toContain(sent.body.queueItemId);
    expect(sweepLateralSends(context, later()).reported).toEqual([]);

    expect(noticesTo(caller.id)).toHaveLength(1);
    expect(noticesTo(caller.id)[0]).toContain(`${sent.body.queueItemId} asked to interrupt and has not been read.`);
    finish();
  });

  it("is reported again for a later send in the same turn, which was promised the same", async () => {
    const { context, target, caller, finish } = await busyTarget("unread-twice", "waiting");
    const first = await post(context, target.id, { message: "stop, do X instead", interrupt: true }, toolHeaders(caller.id));
    expect(sweepLateralSends(context, later()).reported).toContain(first.body.queueItemId);
    const second = await post(context, target.id, { message: "and Y after it", interrupt: true }, toolHeaders(caller.id));

    expect(sweepLateralSends(context, later()).reported).toContain(second.body.queueItemId);
    expect(sweepLateralSends(context, later()).reported).toEqual([]);
    expect(noticesTo(caller.id)).toHaveLength(2);
    finish();
  });

  it("is reported once however many turns the target works through, and a withdrawn later one does not raise it again", async () => {
    const { context, target, caller, finish } = await busyTarget("unread-turns", "waiting");
    const first = await post(context, target.id, { message: "stop, do X instead", interrupt: true }, toolHeaders(caller.id));
    const second = await post(context, target.id, { message: "and Y after it", interrupt: true }, toolHeaders(caller.id));
    expect(sweepLateralSends(context, later()).reported).toEqual([first.body.queueItemId, second.body.queueItemId]);

    // Another turn started ahead of them, as when the lane has older work.
    const nextTurn = (token: string) => dbModule.initDb().prepare("UPDATE sessions SET attempt_token = ? WHERE id = ?").run(token, target.id);
    for (const token of ["turn-2", "turn-3"]) {
      nextTurn(token);
      expect(registry.getSession(target.id)!.attemptToken).toBe(token);
      expect(sweepLateralSends(context, later()).reported).toEqual([]);
    }
    dbModule.initDb().prepare("UPDATE queue_items SET status = 'cancelled' WHERE id = ?").run(second.body.queueItemId);
    expect(sweepLateralSends(context, later()).reported).toEqual([]);
    expect(noticesTo(caller.id)).toHaveLength(1);
    finish();
  });

  it("is reported when an earlier notice named it as merely waiting, before it was sent again asking to interrupt", async () => {
    const { context, target, caller, finish } = await busyTarget("unread-resent", "waiting");
    const plain = await post(context, target.id, { message: "please do X" }, toolHeaders(caller.id));
    const silent = { now: Date.now() + LATERAL_SILENT_AFTER_MS + 60_000 };
    expect(sweepLateralSends(context, silent).reported).toEqual([plain.body.queueItemId]);

    const again = await post(context, target.id, { message: "please do X", interrupt: true }, toolHeaders(caller.id));
    expect(again.body).toMatchObject({ status: "duplicate", interrupt: "waiting", queueItemId: plain.body.queueItemId });

    expect(sweepLateralSends(context, later()).reported).toEqual([plain.body.queueItemId]);
    expect(noticesTo(caller.id)[1]).toContain(`${plain.body.queueItemId} asked to interrupt and has not been read.`);
    expect(sweepLateralSends(context, later()).reported).toEqual([]);
    expect(noticesTo(caller.id)).toHaveLength(2);
    finish();
  });

  it("is reported when it is an older message sent again as an interrupt, behind a newer one already reported", async () => {
    const { context, target, caller, finish } = await busyTarget("unread-older", "waiting");
    const older = await post(context, target.id, { message: "please do X" }, toolHeaders(caller.id));
    const newer = await post(context, target.id, { message: "and Y", interrupt: true }, toolHeaders(caller.id));
    expect(sweepLateralSends(context, later()).reported).toContain(newer.body.queueItemId);

    await post(context, target.id, { message: "please do X", interrupt: true }, toolHeaders(caller.id));

    expect(sweepLateralSends(context, later()).reported).toContain(older.body.queueItemId);
    expect(sweepLateralSends(context, later()).reported).toEqual([]);
    expect(noticesTo(caller.id)).toHaveLength(2);
    finish();
  });

  it("is still reported after a crash, when the cut-off turn is replayed ahead of it", async () => {
    const { context, target, caller, finish } = await busyTarget("unread-crash", "waiting");
    const sent = await post(context, target.id, { message: "stop, do X instead", interrupt: true }, toolHeaders(caller.id));

    // On the row, not in memory: this process survives what the gateway would not.
    expect(dbModule.initDb().prepare("SELECT mid_turn FROM queue_items WHERE id = ?").pluck().get(sent.body.queueItemId)).toBe(1);
    // What a boot after a crash does: the row left running goes back to the head of the lane, and is run again.
    recoverStaleQueueItems();
    const restarted = boundaryEngine("waiting");
    const after = makeContext(restarted.engine, new queueModule.SessionQueue(), []);
    api.resumePendingWebQueueItems(after);
    await eventually(() => expect(restarted.prompts).toHaveLength(1));

    expect(sweepLateralSends(after, later()).reported).toContain(sent.body.queueItemId);
    expect(noticesTo(caller.id)).toHaveLength(1);
    restarted.finish();
    finish();
  });

  it("is not told to replace a message already being handed to the running turn", { timeout: 15_000 }, async () => {
    const { context, target, stranger, settles, finish } = await joinableTarget("unread-handed");
    const sent = await post(context, target.id, { message: "one more thing", interrupt: true }, toolHeaders(stranger.id));
    expect(sent.body).toMatchObject({ interrupt: "joining" });

    expect(sweepLateralSends(context, later()).reported).toContain(sent.body.queueItemId);
    const notice = noticesTo(stranger.id)[0]!;
    expect(notice).toContain("can no longer be replaced");
    expect(notice).not.toContain("supersedes");
    settles[0]!("steered");
    finish();
  });

  it("says nothing of a busy target for a send that did not ask", async () => {
    const { context, target, caller, finish } = await busyTarget("not-asked", "waiting");
    await post(context, target.id, { message: "when you are done" }, toolHeaders(caller.id));

    expect(sweepLateralSends(context, later()).reported).toEqual([]);
    expect(noticesTo(caller.id)).toEqual([]);
    finish();
  });
});

describe("stopping a session with agents' messages waiting", () => {
  it("gives the caller its own words back, and tells every other sender theirs were dropped", async () => {
    const { context, target, caller, finish } = await busyTarget("stopped", "waiting");
    const other = createParent("interrupt-stopped-other");
    const mine = await post(context, target.id, { message: "the plan changed: use the new schema" }, toolHeaders(caller.id));
    const theirs = await post(context, target.id, { message: "your review is back" }, toolHeaders(other.id));

    const stop = makeResponse();
    const req = Object.assign(Readable.from([Buffer.from("{}")]), {
      method: "POST", url: `/api/sessions/${target.id}/stop`,
      headers: { host: "gateway.test", authorization: "Bearer test-token", "content-type": "application/json", ...toolHeaders(caller.id) },
    });
    await api.handleApiRequest(req as never, stop.res, context);

    expect(stop.body).toMatchObject({ status: "stopped", droppedSends: [{ id: mine.body.queueItemId, message: "the plan changed: use the new schema" }] });
    expect(stop.body.droppedSends).toHaveLength(1);
    expect(noticesTo(caller.id)).toEqual([]);
    expect(noticesTo(other.id)).toHaveLength(1);
    expect(noticesTo(other.id)[0]).toContain(`- ${theirs.body.queueItemId}: your review is back`);
    expect(noticesTo(other.id)[0]).toContain("Send again if still needed, once the session has been started again.");
    finish();
  });

  it("leaves the telling to a caller that is replacing the session, who can tell its own sender too when no answer will", async () => {
    const { context, target, caller, finish } = await busyTarget("stop-replacing", "waiting");
    const other = createParent("interrupt-stop-replacing-other");
    await post(context, target.id, { message: "mine" }, toolHeaders(caller.id));
    await post(context, target.id, { message: "theirs" }, toolHeaders(other.id));

    const { dropped } = stopSession(context, registry.getSession(target.id)!, "running", { stoppedBy: caller.id, replacing: true });
    expect([...noticesTo(caller.id), ...noticesTo(other.id)]).toEqual([]);

    // The replacement could not be made: there is no successor to name.
    dropped.tell({ ownToo: true });
    for (const id of [caller.id, other.id]) expect(noticesTo(id)).toEqual([expect.stringContaining("once the session has been started again")]);
    finish();
  });

  /** One sender's sends folded twice: the first two into the third, then all of those into the fourth, with a fifth sent after it. */
  async function foldedSends(suffix: string) {
    const { context, target, caller, finish } = await busyTarget(suffix, "waiting");
    const sender = createParent(`interrupt-${suffix}-sender`);
    const words = [`plan one ${"x".repeat(300)}`, "plan one again", "correction: plan two", "plan two", "and plan three"];
    const ids: string[] = [];
    const say = async (message: string) => { ids.push((await post(context, target.id, { message }, toolHeaders(sender.id))).body.queueItemId as string); };
    for (const message of words.slice(0, 3)) await say(message);
    expect(foldParkedLateralSends(target.sessionKey, ids[2])).toHaveLength(2);
    await say(words[3]);
    await say(words[4]);
    expect(foldParkedLateralSends(target.sessionKey, ids[3])).toEqual([ids[2], ids[4]]);
    return { context, target, caller, sender, finish, words, ids };
  }

  it("counts and shows each message folded into another under its own id, a correction included", async () => {
    const t = await foldedSends("stop-folded");

    const stopped = stopSession(t.context, registry.getSession(t.target.id)!, "running", { stoppedBy: t.caller.id });

    expect(stopped.cancelled).toBe(5);
    const [notice] = noticesTo(t.sender.id);
    expect(notice).toContain("5 messages you sent");
    for (const [i, id] of t.ids.entries()) {
      const shown = t.words[i].length > 200 ? `${t.words[i].slice(0, 200)}…` : t.words[i];
      expect(notice).toContain(`\n- ${id}: ${shown}\n`);
    }
    t.finish();
  });

  it("gives them back one by one, whole, when their sender asked for the stop", async () => {
    const t = await foldedSends("stop-folded-own");

    const { own } = stopSession(t.context, registry.getSession(t.target.id)!, "running", { stoppedBy: t.sender.id }).dropped;

    const byId = new Map(own.map((send) => [send.id, send.message]));
    expect(own).toHaveLength(5);
    expect(t.ids.map((id) => byId.get(id))).toEqual(t.words);
    expect(noticesTo(t.sender.id)).toEqual([]);
    t.finish();
  });
});
