import { describe, expect, it } from "vitest";
import { EnergyVad } from "../providers/energy-vad.js";
import { createHarness, type Harness } from "./hub-harness.js";
import { settle } from "./fakes.js";
import type { VoiceAttachment } from "../attachment.js";

/** 20 ms of a tone well above the loudness detector's level, and of silence. */
const LOUD = Buffer.alloc(640);
for (let i = 0; i < 320; i += 1) LOUD.writeInt16LE(i % 2 ? 6000 : -6000, i * 2);
const QUIET = Buffer.alloc(640);

const frames = (ms: number) => Math.round(ms / 20);
/** Audio in real time: the clock moves with every frame, so the hold's timer runs against the audio the way it does live. */
function feedLive(h: Harness, attachment: VoiceAttachment, frame: Buffer, ms: number): void {
  for (let i = 0; i < frames(ms); i += 1) {
    attachment.onBinary(frame);
    h.clock.advance(20);
  }
}
const feed = (attachment: VoiceAttachment, frame: Buffer, ms: number) => { for (let i = 0; i < frames(ms); i += 1) attachment.onBinary(frame); };

/** The real loudness detector, with a 2 s silence for a normal turn and 3 s after an interruption. */
function harness(): Harness {
  return createHarness({
    config: { vad: { threshold: 0.5, minSpeechMs: 250, silenceMs: 2000, unfinishedHoldMs: 800, afterInterruptSilenceMs: 3000, prerollMs: 300 } },
    createVad: (config) => new EnergyVad(config.vad),
  });
}

/** Speak over a reply that is playing: the client's onset detector fires and the gateway's speech detector follows. 1 s of voice. */
async function interrupt(h: Harness, attachment: VoiceAttachment): Promise<void> {
  h.event("session:started");
  h.delta("text", "Alpha one two three. ");
  await settle();
  attachment.onText(JSON.stringify({ type: "barge_in", segmentId: 1, playedMs: 100 }));
  feedLive(h, attachment, LOUD, 1000);
}

describe("silence that ends an utterance after a barge-in", () => {
  it("a pause longer than the normal silence but shorter than the post-interrupt one does not end the utterance, up to the edge of the window", async () => {
    // Normal silence 2000 ms, post-interrupt 3000 ms: a normal turn would have ended at 2000 ms.
    for (const pauseMs of [2100, 2500, 2980]) {
      const h = harness();
      const { attachment } = h.connect();
      await interrupt(h, attachment);
      feedLive(h, attachment, QUIET, pauseMs);
      feedLive(h, attachment, LOUD, 1000);
      expect(h.stt.streams, `pause ${pauseMs}`).toHaveLength(1);
      expect(h.stt.last().ended, `pause ${pauseMs}`).toBe(false);
    }
  });

  it("a pause longer than the post-interrupt silence ends it, and the speech after is a new utterance", async () => {
    const h = harness();
    const { attachment } = h.connect();
    await interrupt(h, attachment);
    feedLive(h, attachment, QUIET, 3400); // past the window and the 250 ms the VAD needs to report resumed speech
    expect(h.stt.last().ended).toBe(true);
    feedLive(h, attachment, LOUD, 1000);
    expect(h.stt.streams).toHaveLength(2);
  });

  it("the same pauses end a normal turn at the normal silence", async () => {
    const h = harness();
    const { attachment } = h.connect();
    feedLive(h, attachment, LOUD, 1000);
    feedLive(h, attachment, QUIET, 2100);
    expect(h.stt.last().ended).toBe(true);
  });

  it("a normal turn still ends at the normal silence", async () => {
    const h = harness();
    const { attachment } = h.connect();
    feed(attachment, LOUD, 1000);
    feed(attachment, QUIET, 1900);
    expect(h.stt.last().ended).toBe(false);
    feed(attachment, QUIET, 100);
    expect(h.stt.last().ended).toBe(true);
  });
});
