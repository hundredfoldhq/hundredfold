/** A tool call's summary in voice mode: said beside the beep, once, and dropped when it is no longer news. */
import { describe, expect, it } from "vitest";
import type { VoiceAttachment } from "../attachment.js";
import { toolSummary, TOOL_SUMMARY_MAX } from "../tool-summary.js";
import { BARGE_IN_GRACE_MS, CLIENT_GUARD_MS } from "../barge-in.js";
import type { ReplyVoice } from "../reply-voice.js";
import { advanceAnswering, createHarness, playedAll, SESSION, type Harness } from "./hub-harness.js";
import { settle, type FakeSocket } from "./fakes.js";

const texts = (socket: FakeSocket): unknown[] => socket.ofType("segment_start").map((f) => f.text);

const call = (id: string, description?: string, toolName = "Bash") => ({
  toolName, toolId: id,
  toolDetail: { input: { command: "make release", ...(description ? { description } : {}) } },
});

/** A turn is running on an open call. */
function working() {
  const h = createHarness();
  const { socket, attachment } = h.connect();
  h.event("session:started");
  return { h, socket, attachment };
}

const voiceOf = (attachment: VoiceAttachment): ReplyVoice => (attachment as unknown as { voice: ReplyVoice }).voice;

/** Synthesis of `text` stops after its first chunk until the returned function is called. */
function stallAfterFirstChunk(h: Harness, text: string): () => void {
  const synthesize = h.tts.synthesize.bind(h.tts);
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  h.tts.synthesize = async function* (sentence, options) {
    let first = true;
    for await (const chunk of synthesize(sentence, options)) {
      yield chunk;
      if (first && sentence === text) await gate;
      first = false;
    }
  };
  return finish;
}

async function played(socket: FakeSocket, attachment: VoiceAttachment): Promise<void> {
  playedAll(socket, attachment);
  await settle();
}

describe("what counts as a summary", () => {
  it("is the description of a shell command or a sub-agent, and nothing else of a call", () => {
    expect(toolSummary("Bash", { input: { command: "rm -r out", description: "Clear the build output" } })).toBe("Clear the build output");
    expect(toolSummary("task", { input: { description: "  \nScan the docs\nsecond line" } })).toBe("Scan the docs");
    expect(toolSummary("Bash", { input: { command: "git status" } })).toBeUndefined();
    expect(toolSummary("Bash", { input: { description: "   " } })).toBeUndefined();
    expect(toolSummary("Bash", undefined)).toBeUndefined();
    // Elsewhere a field of this name can be a whole document.
    expect(toolSummary("mcp__calendar__create_event", { input: { description: "Agenda" } })).toBeUndefined();
  });

  it("is cut at a word when it runs long", () => {
    const long = `${"word ".repeat(60)}end`;
    const cut = toolSummary("Bash", { input: { description: long } })!;
    expect(cut.length).toBeLessThanOrEqual(TOOL_SUMMARY_MAX);
    expect(cut.endsWith("word")).toBe(true);
    const token = "x".repeat(300);
    expect(toolSummary("Bash", { input: { description: token } })).toHaveLength(TOOL_SUMMARY_MAX);
    expect(toolSummary("Bash", { input: { description: `Run ${token}` } })).toHaveLength(TOOL_SUMMARY_MAX);
  });
});

describe("a tool call with a summary", () => {
  it("is spoken once, as speech that is not the reply, while the turn stays working so the beep goes on", async () => {
    const { h, socket, attachment } = working();
    h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
    await settle();
    expect(texts(socket)).toEqual(["Run the release checks"]);
    expect(socket.audio().length).toBeGreaterThan(0);
    expect(socket.ofType("holding")).toEqual([]);
    await played(socket, attachment);
    expect(socket.ofType("turn").at(-1)).toEqual({ type: "turn", state: "working", tool: "Bash" });
    expect(h.tts.calls).toEqual(["Run the release checks"]);
  });

  it("is spoken when the input arrives after the call was announced, as on Claude, and only once", async () => {
    const { h, socket, attachment } = working();
    h.delta("tool_use", "Bash", { toolName: "Bash", toolId: "t1" });
    await settle();
    expect(texts(socket)).toEqual([]);
    h.delta("tool_update", "Bash", call("t1", "Run the release checks"));
    await settle();
    await played(socket, attachment);
    h.delta("tool_update", "Bash", call("t1", "Run the release checks"));
    await settle();
    expect(texts(socket)).toEqual(["Run the release checks"]);
  });

  it("waits until the client has played the text before the call", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "I will check the release now.");
    h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
    await settle();
    // Made ahead, so it follows without a gap, but not sent while the text before it is still playing.
    expect(h.tts.calls).toEqual(["I will check the release now.", "Run the release checks"]);
    expect(texts(socket)).toEqual(["I will check the release now."]);
    await played(socket, attachment);
    expect(texts(socket)).toEqual(["I will check the release now.", "Run the release checks"]);
  });

  it("is still said when its call returned before the text ahead of it had played", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "I will check the release now.");
    h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
    h.delta("tool_result", "ok", { toolId: "t1" });
    await settle();
    await played(socket, attachment);
    expect(texts(socket)).toEqual(["I will check the release now.", "Run the release checks"]);
  });
});

describe("a tool call without a summary", () => {
  it("is heard as the beep alone: never its command or name", async () => {
    const { h, socket } = working();
    h.delta("tool_use", "Bash", call("t1"));
    h.delta("tool_update", "Bash", call("t1"));
    h.delta("tool_use", "Using exec", { toolName: "exec", toolId: "t2", input: "ls -la" });
    await settle();
    expect(h.tts.calls).toEqual([]);
    expect(socket.audio()).toEqual([]);
    expect(socket.ofType("turn").at(-1)).toMatchObject({ state: "working" });
  });

  it("makes a finished call's unsaid summary stale", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "Looking.");
    h.delta("tool_use", "Bash", call("t1", "List the files"));
    h.delta("tool_result", "ok", { toolId: "t1" });
    h.delta("tool_use", "Read", { toolName: "Read", toolId: "t2" });
    await settle();
    await played(socket, attachment);
    expect(texts(socket)).toEqual(["Looking."]);
  });
});

describe("summaries that are stale by the time they could be said", () => {
  it("drops a returned call's when the next starts, for calls announced together as on Claude", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "Looking.");
    h.delta("tool_use", "Bash", { toolName: "Bash", toolId: "t1" });
    h.delta("tool_use", "Read", { toolName: "Read", toolId: "t2" });
    h.delta("tool_update", "Bash", call("t1", "List the files"));
    h.delta("tool_result", "ok", { toolId: "t1" });
    h.delta("tool_update", "Read", { toolName: "Read", toolId: "t2", toolDetail: { input: { file_path: "a" } } });
    await settle();
    await played(socket, attachment);
    expect(texts(socket)).toEqual(["Looking."]);
  });

  it("leaves only the newest of a burst of calls, and none once the turn is over", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "Looking.");
    for (const n of [1, 2, 3, 4]) h.delta("tool_use", "Bash", call(`t${n}`, `Step ${n}`));
    await settle();
    await played(socket, attachment);
    expect(texts(socket)).toEqual(["Looking.", "Step 4"]);
    // More quick calls while that one plays: the work ends before any of them could be said.
    for (const n of [5, 6, 7]) {
      h.delta("tool_use", "Bash", call(`t${n}`, `Step ${n}`));
      h.delta("tool_result", "ok", { toolId: `t${n}` });
    }
    h.event("session:completed", { result: "", error: null });
    await settle();
    await played(socket, attachment);
    await settle();
    expect(texts(socket)).toEqual(["Looking.", "Step 4"]);
    expect(socket.ofType("turn").at(-1)).toEqual({ type: "turn", state: "idle" });
  });

  it("keeps the one being made when more arrive, so a quick run of calls is not left unsaid", async () => {
    const { h, socket, attachment } = working();
    let release!: () => void;
    h.tts.gate = new Promise<void>((resolve) => { release = resolve; });
    for (const n of [1, 2, 3]) h.delta("tool_use", "Bash", call(`t${n}`, `Step ${n}`));
    release();
    await settle();
    await played(socket, attachment);
    expect(texts(socket)).toEqual(["Step 1", "Step 3"]);
  });

  it("drops one whose audio is still being made when the turn ends", async () => {
    const { h, socket } = working();
    let release!: () => void;
    h.tts.gate = new Promise<void>((resolve) => { release = resolve; });
    h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
    h.event("session:completed", { result: "", error: null });
    release();
    await settle();
    expect(texts(socket)).toEqual([]);
    expect(socket.audio()).toEqual([]);
  });

  it("drops one still being made when another turn starts, or when words cut the running turn's reply off", async () => {
    for (const boundary of ["turn", "words"] as const) {
      const h = createHarness({ engine: { reportsWork: true }, config: { bargeIn: { enabled: false, minSpeechMs: 250, onsetThreshold: 0.02 } } });
      h.state.turnRunning = true;
      const { socket, attachment } = h.connect();
      h.event("session:started");
      let release!: () => void;
      h.tts.gate = new Promise<void>((resolve) => { release = resolve; });
      h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
      if (boundary === "turn") h.event("session:started", { userTurn: false });
      else await h.say(attachment, "new question");
      release();
      await settle();
      expect(texts(socket)).not.toContain("Run the release checks");
    }
  });

  it("drops one still waiting when the reply moves on, and speaks the reply", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "Looking.");
    h.delta("tool_use", "Bash", call("t1", "List the files"));
    h.delta("tool_result", "ok", { toolId: "t1" });
    h.delta("text", "There are two. ");
    await settle();
    await played(socket, attachment);
    expect(texts(socket)).toEqual(["Looking.", "There are two."]);
  });
});

/** The reply's text has played in full; a call's summary is now what there is to talk over. */
async function overSummary(when: "playing" | "being made", text = "I will check the release now.") {
  const { h, socket, attachment } = working();
  if (text) h.delta("text", text);
  let release = (): void => {};
  h.delta("tool_use", "Bash", { toolName: "Bash", toolId: "t1" });
  await settle();
  await played(socket, attachment);
  if (when === "being made") h.tts.gate = new Promise<void>((resolve) => { release = resolve; });
  h.delta("tool_update", "Bash", call("t1", "Run the release checks"));
  await settle();
  const summary = socket.ofType("segment_start").find((f) => f.text === "Run the release checks")?.segmentId as number | undefined;
  socket.clear();
  return { h, socket, attachment, summary, release };
}

/** Nothing of the reply counts as interrupted: not on its stored message, not in what the session is told. */
async function expectNothingInterrupted(h: ReturnType<typeof createHarness>): Promise<void> {
  h.event("session:completed", { result: "I will check the release now.", error: null });
  await settle();
  expect(JSON.stringify(h.merges)).not.toContain("interrupted");
  expect(JSON.stringify(h.merges)).not.toContain("Run the release checks");
  expect(h.delivered.map((d) => d.envelope).join("\n")).not.toContain("interrupted");
}

describe("a summary is silenced like any other speech, and is no part of the reply", () => {
  for (const when of ["playing", "being made"] as const) {
    const stops = when === "playing" ? [{ type: "stop_playback", reason: "speech" }] : [];

    it(`words over one ${when} drop it and interrupt nothing`, async () => {
      const { h, socket, attachment, release } = await overSummary(when);
      await h.say(attachment, "also check the logs");
      release();
      await settle();
      expect(socket.ofType("stop_playback")).toEqual(stops);
      expect(texts(socket)).toEqual([]);
      expect(h.delivered).not.toHaveLength(0);
      await expectNothingInterrupted(h);
    });

    it(`noise over one ${when} interrupts nothing, and the next summary is still said`, async () => {
      const { h, socket, attachment, release } = await overSummary(when);
      await h.say(attachment, "");
      release();
      h.tts.gate = null;
      h.delta("tool_use", "Bash", call("t2", "Count the files"));
      await settle();
      expect(socket.ofType("stop_playback")).toEqual(stops);
      expect(texts(socket)).toEqual(["Count the files"]);
      await expectNothingInterrupted(h);
    });
  }

  it("the client's own barge-in over one interrupts nothing and holds what follows for the words", async () => {
    const { h, socket, attachment, summary } = await overSummary("playing");
    attachment.onText(h.json({ type: "barge_in", segmentId: summary, playedMs: 10 }));
    h.delta("tool_use", "Bash", call("t2", "Count the files"));
    await settle();
    expect(texts(socket)).toEqual([]);
    await h.say(attachment, "stop there");
    expect(socket.ofType("stop_playback")).toEqual([]);
    expect(texts(socket)).toEqual([]);
    await expectNothingInterrupted(h);
  });

  it("the client's barge-in with no words after it lets what follows be said", async () => {
    const { h, socket, attachment, summary } = await overSummary("playing");
    attachment.onText(h.json({ type: "barge_in", segmentId: summary, playedMs: 10 }));
    h.delta("tool_use", "Bash", call("t2", "Count the files"));
    advanceAnswering(h, socket, attachment, BARGE_IN_GRACE_MS);
    await settle();
    expect(texts(socket)).toEqual(["Count the files"]);
  });

  it("the client's barge-in that arrives after the gateway already dropped it cuts no earlier reply", async () => {
    const { h, attachment, summary } = await overSummary("playing", "");
    h.event("session:completed", { result: "", error: null });
    await h.say(attachment, "never mind");
    attachment.onText(h.json({ type: "barge_in", segmentId: summary, playedMs: 10 }));
    await settle();
    expect(JSON.stringify(h.merges)).not.toContain("interrupted");
  });

  it("dropping one ends its synthesis, and a failed one is not reported as the reply's speech failing", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "Looking.");
    for (const n of [1, 2, 3, 4]) h.delta("tool_use", "Bash", call(`t${n}`, `Step ${n}`));
    await settle();
    expect(h.tts.signals.map((signal) => signal.aborted)).toEqual([false, true, true, true, false]);
    h.tts.failOn = "Step 5";
    h.delta("tool_use", "Bash", call("t5", "Step 5"));
    await settle();
    await played(socket, attachment);
    expect(socket.ofType("error")).toEqual([]);
    expect(h.warnings.join("\n")).toContain("synthesis failed");
  });

  it("is not said over the person, and is dropped once their words are delivered", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await h.say(attachment, "check the release");
    h.event("session:started");
    h.vad().start();
    h.audio(attachment, 20);
    h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
    await settle();
    expect(texts(socket)).toEqual([]);
    h.vad().end();
    h.stt.last().final("actually leave it");
    await settle();
    expect(texts(socket)).not.toContain("Run the release checks");
  });

  for (const steerable of [false, true]) {
    const how = steerable ? "steered into the turn" : "sent as the next message";
    for (const held of ["summary", "reply text"] as const) {
      it(`${held} held back by a barge-in and dropped for words ${how} is over: the next reply, heard whole, is not interrupted`, async () => {
        const h = createHarness({ engine: { steerable, reportsWork: false } });
        h.state.turnRunning = true;
        const { socket, attachment } = h.connect();
        h.event("session:started");
        h.delta("text", "I will check the release now. ");
        await settle();
        h.vad().start();
        h.audio(attachment, 10);
        if (held === "summary") h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
        else h.delta("text", "It may take a while. ");
        h.vad().end();
        h.stt.last().final("check the logs instead");
        await settle();
        await played(socket, attachment);
        if (held === "summary") expect(h.tts.signals[h.tts.calls.indexOf("Run the release checks")].aborted).toBe(true);
        if (!steerable) {
          h.event("session:completed", { result: "", error: null });
          h.event("session:started", { userTurn: true });
        }
        h.delta("text", "The logs are clean. ");
        h.event("session:completed", { result: "", error: null });
        await settle();
        await played(socket, attachment);
        expect(socket.ofType("turn").at(-1)).toEqual({ type: "turn", state: "idle" });
        h.merges.length = 0;
        socket.clear();
        await h.say(attachment, "thanks");
        expect(socket.ofType("stop_playback")).toEqual([]);
        expect(JSON.stringify(h.merges)).not.toContain("interrupted");
        expect(h.delivered.at(-1)!.envelope).not.toContain("interrupted");
      });
    }
  }

  it("sentences replayed after a cough and then heard are recorded as heard when a summary is talked over next", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "The first part is done. The second part is done. ");
    await settle();
    attachment.onText(h.json({ type: "barge_in", segmentId: socket.ofType("segment_start")[0].segmentId, playedMs: 0 }));
    // Queued during the hold, so its id is lower than those of the sentences spoken again before it.
    h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
    socket.clear();
    advanceAnswering(h, socket, attachment, BARGE_IN_GRACE_MS);
    await settle();
    await played(socket, attachment);
    expect(texts(socket)).toEqual(["The first part is done.", "The second part is done.", "Run the release checks"]);
    h.delta("text", "The third part is next. ");
    await settle();
    attachment.onText(h.json({ type: "barge_in", segmentId: socket.ofType("segment_start")[2].segmentId, playedMs: 10 }));
    await h.say(attachment, "stop there");
    h.event("session:completed", { result: "", error: null });
    await settle();
    expect(h.merges.at(-1)?.patch).toMatchObject({ voice: { spokenText: "The first part is done. The second part is done.", interrupted: true } });
    expect(h.delivered.at(-1)!.envelope).toContain('heard only: "The first part is done. The second part is done."');
  });

  it("one the client dropped without a word does not silence those after it, once a new turn starts", async () => {
    const { h, socket } = working();
    h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
    await settle();
    h.event("session:completed", { result: "", error: null });
    h.event("session:started", { userTurn: true });
    h.delta("tool_use", "Bash", call("t2", "Count the files"));
    await settle();
    expect(texts(socket)).toEqual(["Run the release checks", "Count the files"]);
    expect(socket.ofType("stop_playback")).toEqual([{ type: "stop_playback", reason: "new_reply" }]);
    expect(JSON.stringify(h.merges)).not.toContain("interrupted");
  });

  for (const [what, speak, text] of [
    ["a summary", (h) => h.delta("tool_use", "Bash", call("t1", "Run the release checks")), "Run the release checks"],
    ["a holding line", (_h, attachment) => voiceOf(attachment).speakHolding("One moment."), "One moment."],
    ["a sentence of the reply", (h) => h.delta("text", "Looking now. "), "Looking now."],
  ] as Array<[string, (h: Harness, attachment: VoiceAttachment) => void, string]>) {
    it(`${what} the client dropped itself with barge-in off does not silence the summaries after it`, async () => {
      const h = createHarness({ config: { bargeIn: { enabled: false, minSpeechMs: 250, onsetThreshold: 0.02 } } });
      const { socket, attachment } = h.connect();
      h.event("session:started");
      speak(h, attachment);
      await settle();
      attachment.onText(h.json({ type: "barge_in", segmentId: socket.ofType("segment_start")[0].segmentId, playedMs: 10 }));
      h.delta("tool_use", "Bash", call("t2", "Count the files"));
      h.clock.advance(CLIENT_GUARD_MS - 1);
      await settle();
      // The client still drops whatever starts now.
      expect(texts(socket)).toEqual([text]);
      h.clock.advance(1);
      await settle();
      expect(texts(socket)).toEqual([text, "Count the files"]);
      expect(socket.ofType("stop_playback")).toEqual([]);
      expect(JSON.stringify(h.merges)).not.toContain("interrupted");
    });
  }

  for (const [what, speak] of [
    ["a summary", (h) => h.delta("tool_use", "Bash", call("t1", "Run the release checks"))],
    ["a holding line", (_h, attachment) => voiceOf(attachment).speakHolding("One moment.")],
    ["a sentence of the reply", (h) => h.delta("text", "Looking now. ")],
  ] as Array<[string, (h: Harness, attachment: VoiceAttachment) => void]>) {
    it(`with barge-in off, a hang-up does not wait for ${what} the client dropped, only for the goodbye`, async () => {
      const h = createHarness({ config: { bargeIn: { enabled: false, minSpeechMs: 250, onsetThreshold: 0.02 } } });
      const { socket, attachment } = h.connect();
      h.event("session:started");
      speak(h, attachment);
      await settle();
      const dropped = socket.ofType("segment_start")[0].segmentId;
      attachment.onText(h.json({ type: "barge_in", segmentId: dropped, playedMs: 10 }));
      h.clock.advance(CLIENT_GUARD_MS);
      h.hub.endCall(SESSION);
      h.delta("text", "Goodbye. ");
      h.event("session:completed", { result: "", error: null });
      await settle();
      expect(socket.ofType("detached")).toEqual([]);
      for (const end of socket.ofType("segment_end")) {
        if (end.segmentId !== dropped) attachment.onText(h.json({ type: "played", segmentId: end.segmentId }));
      }
      expect(socket.ofType("detached")).toEqual([{ type: "detached", reason: "ended" }]);
    });
  }

  it("with barge-in off, a new message stops a playing one although a dropped holding line was never played", async () => {
    const h = createHarness({ config: { bargeIn: { enabled: false, minSpeechMs: 250, onsetThreshold: 0.02 } } });
    const { socket, attachment } = h.connect();
    h.event("session:started");
    voiceOf(attachment).speakHolding("One moment.");
    await settle();
    attachment.onText(h.json({ type: "barge_in", segmentId: socket.ofType("segment_start")[0].segmentId, playedMs: 10 }));
    h.clock.advance(CLIENT_GUARD_MS);
    h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
    await settle();
    expect(texts(socket)).toEqual(["One moment.", "Run the release checks"]);
    h.event("session:completed", { result: "", error: null });
    h.event("session:started", { userTurn: true });
    expect(socket.ofType("stop_playback")).toEqual([{ type: "stop_playback", reason: "new_reply" }]);
  });

  for (const made of ["sent whole", "still being made"]) {
    it(`a new turn lets one ${made} be said to its end when a holding line waits behind it`, async () => {
      const { h, socket, attachment } = working();
      const finish = made === "sent whole" ? () => {} : stallAfterFirstChunk(h, "Run the release checks");
      h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
      await settle();
      expect(texts(socket)).toEqual(["Run the release checks"]);
      voiceOf(attachment).speakHolding("One moment.");
      await settle();
      h.event("session:completed", { result: "", error: null });
      h.event("session:started", { userTurn: true });
      finish();
      await settle();
      expect(texts(socket)).toEqual(["Run the release checks", "One moment."]);
      expect(socket.ofType("stop_playback")).toEqual([]);
      // A segment the client is never told the end of counts as speech for good, and keeps the beeps quiet.
      expect(socket.ofType("segment_end").map((f) => f.segmentId)).toEqual(socket.ofType("segment_start").map((f) => f.segmentId));
    });
  }

  it("talked over in a new turn with a holding line behind it, the sentences heard before it still count as heard", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "The first part is done. The second part is done. ");
    await settle();
    attachment.onText(h.json({ type: "barge_in", segmentId: socket.ofType("segment_start")[0].segmentId, playedMs: 0 }));
    h.delta("tool_use", "Bash", call("t1", "Run the release checks"));
    socket.clear();
    advanceAnswering(h, socket, attachment, BARGE_IN_GRACE_MS);
    await settle();
    await played(socket, attachment);
    voiceOf(attachment).speakHolding("One moment.");
    await settle();
    h.event("session:completed", { result: "", error: null });
    h.event("session:started", { userTurn: true });
    await settle();
    const summary = socket.ofType("segment_start").find((f) => f.text === "Run the release checks")!;
    attachment.onText(h.json({ type: "barge_in", segmentId: summary.segmentId, playedMs: 10 }));
    await h.say(attachment, "stop there");
    expect(h.delivered.at(-1)!.envelope).not.toContain("heard none of it");
    expect(h.merges.at(-1)?.patch).toMatchObject({ voice: { spokenText: "The first part is done. The second part is done." } });
  });

  it("a long run of them does not push the reply out of what is recorded as spoken", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "I will check the release now.");
    for (let n = 1; n <= 210; n += 1) {
      h.delta("tool_use", "Bash", call(`t${n}`, `Step ${n}`));
      await settle();
      await played(socket, attachment);
      socket.clear();
    }
    h.event("session:completed", { result: "", error: null });
    await settle();
    expect(h.merges.at(-1)?.patch).toMatchObject({ voice: { spokenText: "I will check the release now." } });
  });

  it("is not kept for the client's return after a pause", async () => {
    const { h, socket, attachment } = working();
    h.delta("text", "Looking.");
    h.delta("tool_use", "Bash", call("t1", "List the files"));
    await settle();
    h.hub.socketClosed(attachment, socket, 4000);
    h.delta("tool_update", "Bash", call("t2", "Count the files"));
    const back = h.connect({ resuming: true });
    back.attachment.onText(h.json({ type: "resume" }));
    await settle();
    expect(texts(back.socket)).toEqual([]);
  });
});
