import { describe, expect, it } from "vitest";
import { VOICE_KEEPALIVE_MS } from "../../shared/gateway-events.js";
import { RESUME_WINDOW_MS } from "../hub.js";
import { createHarness, OPERATOR, playedAll, SESSION, type Harness } from "./hub-harness.js";
import { settle } from "./fakes.js";

/** The client vanishes with no goodbye, as a locked phone's page does. */
function suspend(h: Harness, c: ReturnType<Harness["connect"]>): void {
  h.hub.socketClosed(c.attachment, c.socket, 1006);
}

describe("a client the device suspended (FR-033)", () => {
  it("keeps its replies: nothing is synthesised for nobody, the finished reply is announced and spoken on resume", async () => {
    const h = createHarness();
    const first = h.connect();
    h.state.replyMessage = "assistant-9";
    suspend(h, first);
    await h.reply("The deploy finished. Everything is green.");
    expect(h.tts.calls).toEqual([]);
    expect(first.socket.audio()).toHaveLength(0);

    const back = h.connect();
    expect(back.attachment).toBe(first.attachment);
    expect(back.socket.ofType("ready")).toHaveLength(1);
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 90_000 }));
    await settle();
    expect(back.socket.ofType("missed")).toEqual([{ type: "missed", messageIds: ["assistant-9"] }]);
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["The deploy finished.", "Everything is green."]);
    expect(back.socket.audio().length).toBeGreaterThan(0);
  });

  it("a reply in flight when the device suspended is part of what was missed, whole", async () => {
    const h = createHarness();
    const first = h.connect();
    h.event("session:started");
    h.delta("text", "Half of it was heard. ");
    await settle();
    suspend(h, first);
    h.delta("text", "The rest came later. ");
    h.event("session:completed", { result: "", error: null });
    await settle();
    const back = h.connect();
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 5_000 }));
    await settle();
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["Half of it was heard.", "The rest came later."]);
  });

  it("several missed replies are announced together and spoken in order; replies after resume are spoken live", async () => {
    const h = createHarness();
    const first = h.connect();
    suspend(h, first);
    h.state.replyMessage = "m-1";
    await h.reply("First missed.");
    h.state.replyMessage = "m-2";
    await h.reply("Second missed.");
    const back = h.connect();
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 1 }));
    await settle();
    expect(back.socket.ofType("missed")[0].messageIds).toEqual(["m-1", "m-2"]);
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["First missed.", "Second missed."]);
    await h.reply("Live after resume.");
    expect(back.socket.ofType("segment_start").map((f) => f.text).slice(-1)).toEqual(["Live after resume."]);
  });

  it("nothing missed: resume says nothing", async () => {
    const h = createHarness();
    const first = h.connect();
    suspend(h, first);
    const back = h.connect();
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 1 }));
    await settle();
    expect(back.socket.ofType("missed")).toHaveLength(0);
  });

  it("what was missed is announced once, not again by a second resume", async () => {
    const h = createHarness();
    const first = h.connect();
    suspend(h, first);
    await h.reply("Once only.");
    const back = h.connect();
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 1 }));
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 1 }));
    await settle();
    expect(back.socket.ofType("missed")).toHaveLength(1);
    expect(h.tts.calls).toEqual(["Once only."]);
  });

  it("after the ten-minute window a new socket starts clean, with nothing to be told of", async () => {
    const h = createHarness();
    const first = h.connect();
    suspend(h, first);
    await h.reply("Too late for this one.");
    h.clock.advance(RESUME_WINDOW_MS + 1);
    const fresh = h.connect();
    expect(fresh.attachment).not.toBe(first.attachment);
    fresh.attachment.onText(h.json({ type: "resume", suspendedMs: RESUME_WINDOW_MS }));
    await settle();
    expect(fresh.socket.ofType("missed")).toHaveLength(0);
    expect(h.tts.calls).toEqual([]);
  });

  it("the window is kept for the same principal and session only", async () => {
    const h = createHarness();
    const first = h.connect();
    suspend(h, first);
    const other = h.connect({ principal: { kind: "member", userId: "x", userSessionId: "u" } });
    expect(other.attachment).toBeNull();
    const elsewhere = h.connect({ sessionId: "s2" });
    expect(elsewhere.attachment).not.toBe(first.attachment);
    expect(h.hub.get(SESSION)).toBe(first.attachment);
  });

  it("a deleted session ends a suspended attachment, and the window timer is gone with it", async () => {
    const h = createHarness();
    const first = h.connect();
    suspend(h, first);
    h.event("session:deleted");
    expect(h.hub.size()).toBe(0);
    expect(h.clock.pending()).toBe(0);
  });

  it("listening resumes with a fresh VAD, and a barge-in pending at suspension does not linger", async () => {
    const h = createHarness();
    const first = h.connect();
    h.event("session:started");
    h.delta("text", "Speaking now. ");
    await settle();
    first.attachment.onText(h.json({ type: "barge_in", segmentId: 1, playedMs: 5 }));
    suspend(h, first);
    expect(h.vads[0].closed).toBe(true);
    const back = h.connect();
    expect(h.vads).toHaveLength(2);
    h.clock.advance(5_000);
    await settle();
    // The stale stop did not resume speech of a reply nobody is there to hear.
    expect(back.socket.ofType("segment_start")).toHaveLength(0);
    await h.say(back.attachment, "I am back");
    expect(h.delivered.map((d) => d.text)).toEqual(["I am back"]);
    expect(OPERATOR.kind).toBe("operator");
  });
});

describe("a client that lost its connection before the gateway noticed (?resume=1)", () => {
  it("resumes the conversation instead of taking it over, and gets what the dead socket was sent and never played", async () => {
    const h = createHarness();
    const first = h.connect();
    h.state.replyMessage = "assistant-7";
    // A reply finishes and is sent into a connection that has died; the gateway does not know yet.
    await h.reply("The build is done. Two tests failed.");
    expect(first.socket.ofType("segment_start").length).toBeGreaterThan(0);
    const back = h.connect({ resuming: true });
    expect(back.attachment).toBe(first.attachment);
    expect(first.socket.closed).toEqual({ code: 1000, reason: "replaced" });
    expect(back.socket.ofType("detached")).toHaveLength(0);
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 30_000 }));
    await settle();
    expect(back.socket.ofType("missed")).toEqual([{ type: "missed", messageIds: ["assistant-7"] }]);
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["The build is done.", "Two tests failed."]);
    // The old socket's own close comes late: it is stale and leaves the resumed conversation alone.
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    expect(back.attachment.suspended).toBe(false);
    // The window of the dead socket runs out while the new one is live and answering.
    for (let waited = 0; waited <= RESUME_WINDOW_MS; waited += VOICE_KEEPALIVE_MS) {
      h.clock.advance(VOICE_KEEPALIVE_MS);
      back.attachment.onPong(back.socket);
    }
    await h.reply("Still here.");
    expect(back.socket.ofType("segment_start").map((f) => f.text).slice(-1)).toEqual(["Still here."]);
  });

  it("only what was not heard of a cut-off reply is replayed", async () => {
    const h = createHarness();
    const first = h.connect();
    await h.reply("First sentence. Second sentence.");
    const [heard] = first.socket.ofType("segment_start");
    first.attachment.onText(h.json({ type: "played", segmentId: heard.segmentId }));
    const back = h.connect({ resuming: true });
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 1 }));
    await settle();
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["Second sentence."]);
  });

  it("a pause keeps only replies that finish while paused, not the rest of one the user stopped listening to", async () => {
    const h = createHarness();
    const first = h.connect();
    await h.reply("First sentence. Second sentence.");
    h.hub.socketClosed(first.attachment, first.socket, 4000);
    const back = h.connect();
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 1 }));
    await settle();
    expect(back.socket.ofType("missed")).toHaveLength(0);
    expect(back.socket.ofType("segment_start")).toHaveLength(0);
  });

  it("a connection the client let go of to reconnect (4001) keeps the unheard part, as a lost one does", async () => {
    const h = createHarness();
    const first = h.connect();
    await h.reply("First sentence. Second sentence.");
    h.hub.socketClosed(first.attachment, first.socket, 4001);
    const back = h.connect({ resuming: true });
    expect(back.attachment).toBe(first.attachment);
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 1 }));
    await settle();
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["First sentence.", "Second sentence."]);
  });

  it("a reply heard to its end is not replayed", async () => {
    const h = createHarness();
    const first = h.connect();
    await h.reply("All of it was heard.");
    playedAll(first.socket, first.attachment);
    const back = h.connect({ resuming: true });
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 1 }));
    await settle();
    expect(back.socket.ofType("missed")).toHaveLength(0);
    expect(back.socket.ofType("segment_start")).toHaveLength(0);
  });

  it("the flag gives another principal nothing: refused as in use, and the conversation is left alone", async () => {
    const h = createHarness();
    const first = h.connect();
    const other = h.connect({ principal: { kind: "member", userId: "u-2", userSessionId: "s-2" }, resuming: true });
    expect(other.attachment).toBeNull();
    expect(other.socket.closed).toEqual({ code: 4409, reason: "in_use" });
    expect(first.socket.closed).toBeNull();
    expect(first.attachment.suspended).toBe(false);
    await h.reply("Still for the first client.");
    expect(first.socket.ofType("segment_start").map((f) => f.text)).toEqual(["Still for the first client."]);
  });

  it("without the flag a new socket from the same client still takes over, as before", () => {
    const h = createHarness();
    const first = h.connect();
    const second = h.connect();
    expect(second.attachment).not.toBe(first.attachment);
    expect(first.socket.ofType("detached")).toEqual([{ type: "detached", reason: "taken_over" }]);
  });
});

describe("a client that came back and said hello without resume", () => {
  it("is a live attachment again: another tab taking over is told, and the first one is closed", async () => {
    const h = createHarness();
    const first = h.connect();
    suspend(h, first);
    const second = h.connect();
    expect(second.attachment.suspended).toBe(false);
    const third = h.connect();
    expect(second.socket.ofType("detached")).toEqual([{ type: "detached", reason: "taken_over" }]);
    expect(second.socket.closed?.code).toBe(1000);
    expect(third.socket.ofType("ready")).toHaveLength(1);
    expect(h.hub.size()).toBe(1);
  });

  it("dropping again still collects replies, so a later resume announces and speaks them", async () => {
    const h = createHarness();
    const first = h.connect();
    suspend(h, first);
    const second = h.connect();
    suspend(h, second);
    expect(second.attachment.suspended).toBe(true);
    h.state.replyMessage = "m-away";
    await h.reply("Finished while away the second time.");
    const third = h.connect();
    third.attachment.onText(h.json({ type: "resume", suspendedMs: 5 }));
    await settle();
    expect(third.socket.ofType("missed")).toEqual([{ type: "missed", messageIds: ["m-away"] }]);
    const starts = third.socket.ofType("segment_start");
    expect(starts.map((f) => f.text)).toEqual(["Finished while away the second time."]);
    // A missed reply's sentences name the stored message they belong to.
    expect(starts[0].messageId).toBe("m-away");
  });

  it("a hello with no earlier suspension changes nothing about the suspend window", async () => {
    const h = createHarness();
    const first = h.connect();
    expect(first.attachment.suspended).toBe(false);
    suspend(h, first);
    expect(first.attachment.suspended).toBe(true);
    h.clock.advance(RESUME_WINDOW_MS + 1);
    expect(h.hub.size()).toBe(0);
  });
});

describe("long work moved to the background (FR-015, FR-016)", () => {
  it("background tasks the engine reports are announced once each, while attached", async () => {
    const tasks = [{ id: "t1", description: "pnpm test", command: "pnpm test" }];
    const h = createHarness({
      decorate: (engine) => {
        (engine as unknown as { backgroundTasks: unknown }).backgroundTasks = () => ({ tasks });
      },
    });
    const { socket } = h.connect();
    h.event("session:background", { transportState: "running", backgroundActivity: null });
    h.event("session:background", { transportState: "running", backgroundActivity: null });
    tasks.push({ id: "t2", description: "", command: "tail -f log" } as never);
    (tasks[1] as { description: string | null }).description = null;
    h.event("session:background", { transportState: "running", backgroundActivity: null });
    expect(socket.ofType("background")).toEqual([
      { type: "background", taskId: "t1", description: "pnpm test" },
      { type: "background", taskId: "t2", description: "tail -f log" },
    ]);
  });

  it("a task the soft interrupt moved is announced once, not again when the engine lists it", async () => {
    const h = createHarness({
      engine: { soft: { preserves: true } },
      decorate: (engine) => {
        (engine as unknown as { backgroundTasks: unknown }).backgroundTasks = () => ({
          tasks: [{ id: "bg-1", description: "sleep 90", command: "sleep 90" }],
        });
      },
    });
    h.state.turnRunning = true;
    h.engine.work = { tool: "Bash", startedAt: h.clock.now() - 9_000, description: "sleep 90", backgroundable: true };
    h.engine.softOutcome = { ended: true, backgrounded: [{ taskId: "bg-1", description: "sleep 90" }] };
    const { socket, attachment } = h.connect();
    await h.say(attachment, "two plus two");
    h.event("session:background", { transportState: "running", backgroundActivity: null });
    expect(socket.ofType("background")).toHaveLength(1);
  });

  it("when the command finishes the session wakes itself and its reply about it is spoken (FR-016)", async () => {
    const h = createHarness({ engine: { soft: { preserves: true } } });
    h.state.turnRunning = true;
    h.engine.work = { tool: "Bash", startedAt: h.clock.now() - 9_000, description: "sleep 90", backgroundable: true };
    h.engine.softOutcome = { ended: true, backgrounded: [{ taskId: "bg-1", description: "sleep 90" }] };
    const { socket, attachment } = h.connect();
    await h.say(attachment, "two plus two");
    h.event("session:completed", { result: "", error: null });
    h.state.turnRunning = false;
    h.event("session:started");
    h.delta("text", "Two plus two is four. ");
    h.event("session:completed", { result: "", error: null });
    await settle();
    playedAll(socket, attachment); // heard, long before the command finishes
    h.event("session:started");
    h.delta("text", "The command finished with done-marker. ");
    h.event("session:completed", { result: "", error: null });
    await settle();
    // The holding line covered the wait for the soft interrupt; then both replies, the second one unprompted.
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual([h.state.config!.holdingLine, "Two plus two is four.", "The command finished with done-marker."]);
    expect(h.engine.kills).toEqual([]);
  });

  it("the real engine reports finished background work as its own CLI-native turn, which only the transcript sync stores (FR-016)", async () => {
    const h = createHarness({ engine: { soft: { preserves: true } } });
    h.state.turnRunning = true;
    h.engine.work = { tool: "Bash", startedAt: h.clock.now() - 9_000, description: "sleep 90", backgroundable: true };
    h.engine.softOutcome = { ended: true, backgrounded: [{ taskId: "bg-1", description: "sleep 90" }] };
    const { socket, attachment } = h.connect();
    await h.say(attachment, "two plus two");
    h.state.replyMessage = h.store("assistant", "Two plus two is four.");
    h.event("session:started");
    h.delta("text", "Two plus two is four. ");
    h.event("session:completed", { result: "", error: null });
    await settle();
    // No gateway turn follows: the CLI re-invokes the model itself, and the sync stores its report.
    const [late] = h.externalTurn("The command finished with done-marker.");
    await settle();
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual([h.state.config!.holdingLine, "Two plus two is four.", "The command finished with done-marker."]);
    expect(socket.audio().length).toBeGreaterThan(0);
    expect(h.merges.find((m) => m.id === late)?.patch).toEqual({ voice: { spokenText: "The command finished with done-marker." } });
  });
});
