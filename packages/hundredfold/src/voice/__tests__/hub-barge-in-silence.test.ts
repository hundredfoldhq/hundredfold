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
const feed = (attachment: VoiceAttachment, frame: Buffer, ms: number) => { for (let i = 0; i < frames(ms); i += 1) attachment.onBinary(frame); };

/** The real loudness detector, with a 2 s silence for a normal turn and 3 s after an interruption. */
function harness(): Harness {
  return createHarness({
    config: { vad: { threshold: 0.5, minSpeechMs: 250, silenceMs: 2000, unfinishedHoldMs: 800, afterInterruptSilenceMs: 3000, prerollMs: 300 } },
    createVad: (config) => new EnergyVad(config.vad),
  });
}

/** Speak over a reply that is playing: the client's onset detector fires and the gateway's speech detector follows. */
async function interrupt(h: Harness, attachment: VoiceAttachment): Promise<void> {
  h.event("session:started");
  h.delta("text", "Alpha one two three. ");
  await settle();
  attachment.onText(JSON.stringify({ type: "barge_in", segmentId: 1, playedMs: 100 }));
  feed(attachment, LOUD, 1000);
}

describe("silence that ends an utterance after a barge-in", () => {
  it("a ~1 s pause inside the interrupting speech does not end it, and the words after it join the same utterance", async () => {
    const h = harness();
    const { attachment } = h.connect();
    await interrupt(h, attachment);
    feed(attachment, QUIET, 1200);
    feed(attachment, LOUD, 1000);
    expect(h.stt.streams).toHaveLength(1);
    expect(h.stt.last().ended).toBe(false);
    feed(attachment, QUIET, 2000);
    h.clock.advance(900);
    expect(h.stt.last().ended).toBe(false);
  });

  it("ends only after the post-interrupt silence, not at the normal one", async () => {
    const h = harness();
    const { attachment } = h.connect();
    await interrupt(h, attachment);
    feed(attachment, QUIET, 2000); // the normal turn's silence: the detector ends here, the interruption holds on
    expect(h.stt.last().ended).toBe(false);
    h.clock.advance(999);
    expect(h.stt.last().ended).toBe(false);
    h.clock.advance(1);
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
