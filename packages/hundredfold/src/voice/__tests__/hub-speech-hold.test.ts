import { describe, expect, it } from "vitest";
import { interruptedNote } from "../envelope.js";
import { createHarness, playedAll, type Harness } from "./hub-harness.js";
import { settle } from "./fakes.js";
import type { VoiceAttachment } from "../attachment.js";
import type { SoftInterruptOutcome } from "../../shared/types.js";
import { DEFAULT_HOLDING_LINE } from "../../shared/voice-config.js";

/**
 * The person pauses, their words so far go to the session, and they carry on talking while the answer is still being
 * written. That answer must not be spoken over them: it waits until their words are known, and is then dropped (they
 * said more) or spoken (it was only noise).
 */

/** The first half of a sentence is said and sent; the turn answering it starts. */
async function firstHalfSent(h: Harness, attachment: VoiceAttachment): Promise<void> {
  await h.say(attachment, "can you book a table for");
  expect(h.delivered).toHaveLength(1);
  h.state.turnRunning = true;
  h.event("session:started");
  await settle();
}

/** The person starts speaking again and is still speaking. */
function resumeSpeaking(h: Harness, attachment: VoiceAttachment): void {
  h.vad().start();
  h.audio(attachment, 10);
}

/** The person stops; the transcript of what they said after the pause is `text`. */
async function stopSpeaking(h: Harness, text: string): Promise<void> {
  h.vad().end();
  h.stt.last().final(text);
  await settle();
}

describe("a reply on its way while the person is still speaking", () => {
  it("is not spoken over them, and is dropped when they turn out to have said more", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    // The answer to the first half arrives, and its turn ends, while they are still talking.
    h.delta("text", "Sure, which restaurant? ");
    h.state.turnRunning = false;
    h.event("session:completed", { result: "Sure, which restaurant?", error: null });
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    expect(socket.audio()).toHaveLength(0);
    expect(socket.ofType("stop_playback")).toHaveLength(0);

    await stopSpeaking(h, "four people at eight tonight");
    // Nothing of the stale answer was ever spoken, and the session is told so.
    expect(socket.ofType("segment_start")).toHaveLength(0);
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1].text).toBe("four people at eight tonight");
    expect(h.delivered[1].envelope).toContain(interruptedNote(""));
    expect(h.merges).toContainEqual({ id: "assistant-1", patch: { voice: { spokenText: "", interrupted: true } } });

    // The answer to the whole sentence is spoken as usual.
    h.event("session:started");
    h.delta("text", "Booked for four at eight. ");
    h.event("session:completed", { result: "Booked for four at eight.", error: null });
    await settle();
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual(["Booked for four at eight."]);
  });

  it("is spoken once the sound that held it turns out to have no words (noise does not silence the assistant)", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    h.delta("text", "Sure, which restaurant? ");
    h.state.turnRunning = false;
    h.event("session:completed", { result: "Sure, which restaurant?", error: null });
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);

    await stopSpeaking(h, "");
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual(["Sure, which restaurant?"]);
    expect(h.delivered).toHaveLength(1);
    playedAll(socket, attachment);
    await settle();
    const voiceMeta = h.merges.map((m) => (m.patch as { voice: { spokenText?: string; interrupted?: boolean } }).voice);
    expect(voiceMeta.map((v) => v.spokenText)).toContain("Sure, which restaurant?");
    expect(voiceMeta.some((v) => v.interrupted)).toBe(false);
  });

  it("a failed recognition releases the held reply too", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    h.delta("text", "Sure, which restaurant? ");
    h.event("session:completed", { result: "Sure, which restaurant?", error: null });
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    // Recognition fails while they are still speaking: the utterance fails there and then.
    h.stt.last().emit({ type: "error", message: "sidecar gone" });
    await settle();
    expect(socket.ofType("error").map((f) => f.code)).toContain("stt_failed");
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual(["Sure, which restaurant?"]);
  });

  it("text that streams while they speak is held as it comes, not only a finished reply", async () => {
    // An engine with a soft interrupt (Claude's): the running turn ends and the person's words follow it.
    const h = createHarness({ engine: { soft: { preserves: true } } });
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    h.delta("text", "Sure. Which restaurant would you like? ");
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    await stopSpeaking(h, "four people at eight");
    expect(socket.ofType("segment_start")).toHaveLength(0);
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1].envelope).toContain(interruptedNote(""));
  });

  it("when nothing of the reply had been written yet, their words go on with no interruption note", async () => {
    const h = createHarness({ engine: { soft: { preserves: true } } });
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    await stopSpeaking(h, "four people at eight");
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1].envelope).not.toContain("interrupted by the user");
    h.state.turnRunning = false;
    h.event("session:completed", { result: "", error: null });
    // The hold is gone: the reply that answers them is spoken.
    h.event("session:started");
    h.delta("text", "Booked. ");
    h.event("session:completed", { result: "Booked.", error: null });
    await settle();
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual(["Booked."]);
  });

  it("a turn that starts while they are already speaking is held as well", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await h.say(attachment, "can you book a table for");
    // They are speaking again before the turn answering the first half has even begun.
    resumeSpeaking(h, attachment);
    h.state.turnRunning = true;
    h.event("session:started");
    h.delta("text", "Sure, which restaurant? ");
    h.state.turnRunning = false;
    h.event("session:completed", { result: "Sure, which restaurant?", error: null });
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    await stopSpeaking(h, "four people at eight");
    expect(socket.ofType("segment_start")).toHaveLength(0);
    expect(h.delivered[1].envelope).toContain(interruptedNote(""));
  });

  it("speech with no reply on its way holds nothing and keeps the ordinary end-of-turn silence", async () => {
    const h = createHarness({ config: { vad: { threshold: 0.5, minSpeechMs: 250, silenceMs: 1000, unfinishedHoldMs: 0, afterInterruptSilenceMs: 3000, prerollMs: 300 } } });
    const { attachment } = h.connect();
    h.vad().start();
    h.audio(attachment, 10);
    h.vad().end();
    // No interruption is under way, so the VAD's end closes the utterance at once: no extra after-interrupt wait.
    expect(h.infos.some((line) => line.includes("utterance_end_held"))).toBe(false);
    expect(h.infos.some((line) => line.includes("reply_hold"))).toBe(false);
    h.stt.last().final("hello");
    await settle();
    expect(h.delivered).toHaveLength(1);
  });

  it("resuming after a pause gets the longer after-interrupt silence, so a second pause does not end the turn early", async () => {
    const h = createHarness({ config: { vad: { threshold: 0.5, minSpeechMs: 250, silenceMs: 1000, unfinishedHoldMs: 0, afterInterruptSilenceMs: 3000, prerollMs: 300 } } });
    const { attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    h.vad().end();
    expect(h.infos.some((line) => line.includes("utterance_end_held"))).toBe(true);
    expect(h.stt.last().ended).toBe(false);
  });

  it("with barge-in turned off nothing is held: the reply plays as before", async () => {
    const h = createHarness({ config: { bargeIn: { enabled: false, minSpeechMs: 250, onsetThreshold: 0.02 } } });
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    h.delta("text", "Sure, which restaurant? ");
    h.event("session:completed", { result: "Sure, which restaurant?", error: null });
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(1);
  });

  it("speech that starts once the reply is already playing is the ordinary barge-in (stop_playback), not a hold", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    h.delta("text", "Sure, which restaurant? ");
    h.event("session:completed", { result: "Sure, which restaurant?", error: null });
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(1);
    resumeSpeaking(h, attachment);
    expect(socket.ofType("stop_playback")).toEqual([{ type: "stop_playback", reason: "speech" }]);
  });
});

/** A soft interrupt that takes as long as the test says: the old turn can go on writing meanwhile. */
function slowSoftInterrupt(h: Harness): () => void {
  let finish: ((outcome: SoftInterruptOutcome) => void) | null = null;
  (h.engine as unknown as { softInterrupt: unknown }).softInterrupt = (id: string, reason: string) => {
    h.engine.softCalls.push(`${id}:${reason}`);
    return new Promise<SoftInterruptOutcome>((resolve) => { finish = resolve; });
  };
  return () => finish?.({ ended: true, backgrounded: [] });
}

describe("while the words that followed are being delivered", () => {
  it("text the old turn writes during a slow soft interrupt is not spoken, after a held reply", async () => {
    const h = createHarness({ engine: { soft: { preserves: true } } });
    const finish = slowSoftInterrupt(h);
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    h.delta("text", "Sure. Which restaurant ");
    await stopSpeaking(h, "four people at eight");
    h.delta("text", "would you like to book at? I can also check times. ");
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    finish();
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    expect(h.delivered[1].envelope).toContain(interruptedNote(""));
    // The old turn ends; nothing of it is ever spoken, and the new turn's reply is.
    h.state.turnRunning = false;
    h.event("session:interrupted");
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    h.state.turnRunning = true;
    h.event("session:started");
    h.delta("text", "Booked for four. ");
    h.event("session:completed", { result: "Booked for four.", error: null });
    await settle();
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual(["Booked for four."]);
    expect(h.merges).toContainEqual({ id: "assistant-1", patch: { voice: { spokenText: "", interrupted: true } } });
  });

  it("when the first text arrives only during the soft interrupt it is held and dropped too, and the session is told", async () => {
    const h = createHarness({ engine: { soft: { preserves: true } } });
    const finish = slowSoftInterrupt(h);
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    await stopSpeaking(h, "four people at eight");
    h.delta("text", "Sure. Which restaurant would you like? ");
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    finish();
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    expect(h.delivered[1].envelope).toContain(interruptedNote(""));
  });

  it("the holding line still plays while the old turn's long work is moved to the background", async () => {
    const h = createHarness({ engine: { soft: { preserves: true } } });
    const finish = slowSoftInterrupt(h);
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    h.engine.work = { tool: "Bash", startedAt: h.clock.now() - 60_000, description: "build", backgroundable: true };
    resumeSpeaking(h, attachment);
    h.delta("text", "Sure. Which restaurant would you like? ");
    await stopSpeaking(h, "four people at eight");
    // The soft interrupt is still running: only the holding line goes out.
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual([DEFAULT_HOLDING_LINE]);
    finish();
    await settle();
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual([DEFAULT_HOLDING_LINE]);
  });

  it("words steered into the running turn let it go on from the start of what it wrote, never mid-sentence", async () => {
    const h = createHarness({ engine: { steerable: true } });
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    resumeSpeaking(h, attachment);
    h.delta("text", "Sure. Which restaurant ");
    await stopSpeaking(h, "four people at eight");
    expect(h.delivered[1].mode).toBe("steer");
    // The turn goes on and is the answer to both: no interruption is claimed.
    expect(h.delivered[1].envelope).not.toContain("interrupted by the user");
    h.delta("text", "would you like to book at? ");
    await settle();
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual(["Sure.", "Which restaurant would you like to book at?"]);
    playedAll(socket, attachment);
    h.state.turnRunning = false;
    h.event("session:completed", { result: "Sure. Which restaurant would you like to book at?", error: null });
    await settle();
    const voiceMeta = h.merges.map((m) => (m.patch as { voice: { interrupted?: boolean } }).voice);
    expect(voiceMeta.some((v) => v.interrupted)).toBe(false);
  });

  it("an ordinary barge-in no longer lets the old turn's later text through during a slow soft interrupt", async () => {
    const h = createHarness({ engine: { soft: { preserves: true } } });
    const finish = slowSoftInterrupt(h);
    const { socket, attachment } = h.connect();
    await firstHalfSent(h, attachment);
    h.delta("text", "Sure. ");
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(1);
    resumeSpeaking(h, attachment);
    await stopSpeaking(h, "four people at eight");
    h.delta("text", "Which restaurant would you like? ");
    await settle();
    finish();
    await settle();
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual(["Sure."]);
  });
});

describe("a pause the capture is holding open", () => {
  it("a turn that starts inside it waits for the person, who then carries on", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await h.say(attachment, "can you book a table for");
    // They carry on before the turn starts, then pause on a word that looks unfinished.
    h.vad().start();
    h.audio(attachment, 10);
    h.stt.last().partial("four people and");
    h.vad().end();
    expect(h.infos.some((line) => line.includes("utterance_end_held"))).toBe(true);
    // The turn answering the first half starts inside that pause; they carry on.
    h.state.turnRunning = true;
    h.event("session:started");
    h.vad().start();
    h.audio(attachment, 10);
    h.delta("text", "Sure, which restaurant? ");
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    h.vad().end();
    h.clock.advance(1000);
    h.stt.last().final("four people and a high chair");
    await settle();
    // Only the holding line (this engine queues behind running work); the stale answer is never spoken.
    expect(socket.ofType("segment_start").map((f) => f.text)).toEqual([DEFAULT_HOLDING_LINE]);
    expect(h.delivered[1].text).toBe("four people and a high chair");
  });
});

