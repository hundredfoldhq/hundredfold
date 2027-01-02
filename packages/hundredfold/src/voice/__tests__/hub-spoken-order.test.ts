import { describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./hub-harness.js";
import { FakeSocket, settle, type FakeSttStream } from "./fakes.js";
import type { VoiceAttachment } from "../attachment.js";

/**
 * Transcripts come back when the provider has them, not in the order the words
 * were spoken: a short sentence said after a pause can be recognised before the
 * long one said first. The session still hears them as they were said.
 */

/** Say something and pause long enough to end the turn; its transcript is not back yet. */
function speak(h: Harness, attachment: VoiceAttachment, frames = 10): FakeSttStream {
  h.vad().start();
  h.audio(attachment, frames);
  h.vad().end();
  return h.stt.last();
}

const words = (h: Harness): string[] => h.delivered.map((delivery) => delivery.text);

function finals(socket: FakeSocket): unknown[] {
  return socket.ofType("transcript").filter((frame) => frame.final).map((frame) => frame.text);
}

describe("two utterances split by a pause reach the session in spoken order", () => {
  it("holds the second, transcribed first, until the first is back", async () => {
    const h = createHarness();
    const { attachment, socket } = h.connect();
    const first = speak(h, attachment, 200);
    const second = speak(h, attachment);

    second.final("and then this");
    await settle();
    expect(words(h)).toEqual([]);

    first.final("first I said this");
    await settle();
    expect(words(h)).toEqual(["first I said this", "and then this"]);
    expect(finals(socket)).toEqual(["first I said this", "and then this"]);
  });

  it("does the same while a turn is running", async () => {
    const h = createHarness({ engine: { steerable: true } });
    const { attachment } = h.connect();
    h.state.turnRunning = true;
    h.event("session:started");
    const first = speak(h, attachment, 200);
    const second = speak(h, attachment);

    second.final("second");
    await settle();
    first.final("first");
    await settle();
    expect(words(h)).toEqual(["first", "second"]);
  });

  it("lets the second go once recognition of the first has failed for good", async () => {
    const h = createHarness();
    const { attachment, socket } = h.connect();
    const first = speak(h, attachment);
    const second = speak(h, attachment);
    second.final("still here");
    await settle();

    // Every stream the first is sent to fails, until the capture gives up on it.
    let failing = first;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      failing.emit({ type: "error", message: "down" });
      h.clock.advance(1000);
      failing = h.stt.last();
    }
    await settle();
    expect(socket.ofType("error").map((frame) => frame.code)).toEqual(["stt_failed"]);
    expect(words(h)).toEqual(["still here"]);
  });

  it("lets the second go when the first turns out to have no words", async () => {
    const h = createHarness();
    const { attachment } = h.connect();
    const first = speak(h, attachment);
    speak(h, attachment).final("only this");
    await settle();
    first.final("");
    await settle();
    expect(words(h)).toEqual(["only this"]);
  });

  it("keeps the order across a lost connection, where the first is still being recognised", async () => {
    const h = createHarness();
    const { attachment, socket } = h.connect();
    const first = speak(h, attachment, 200);
    attachment.onSocketClosed(socket, 1006);

    h.connect({ resuming: true });
    await settle();
    speak(h, attachment).final("after the drop");
    await settle();
    expect(words(h)).toEqual([]);

    first.final("before the drop");
    await settle();
    expect(words(h)).toEqual(["before the drop", "after the drop"]);
  });

  it("sends what is held when a pause drops the utterance ahead of it", async () => {
    const h = createHarness();
    const { attachment, socket } = h.connect();
    speak(h, attachment);
    speak(h, attachment).final("the second");
    await settle();

    attachment.onSocketClosed(socket, 4000);
    await settle();
    expect(words(h)).toEqual(["the second"]);
  });

  it("queues what is held when the call is hung up before the first is back", async () => {
    const h = createHarness();
    const { attachment } = h.connect();
    const first = speak(h, attachment);
    speak(h, attachment).final("the second");
    await settle();

    attachment.onText(h.json({ type: "bye" }));
    await settle();
    first.final("too late");
    await settle();
    expect(h.delivered.map((delivery) => [delivery.text, delivery.mode])).toEqual([["the second", "queue"]]);
  });

  it("queues it before a chat made for a spoken start is discarded as empty", async () => {
    const h = createHarness();
    const deliveredAtDiscard: number[] = [];
    h.deps.discardIfEmptySpokenStart = () => { deliveredAtDiscard.push(h.delivered.length); };
    const { attachment } = h.connect();
    speak(h, attachment);
    speak(h, attachment).final("the second");
    await settle();

    attachment.onText(h.json({ type: "bye" }));
    await settle();
    expect(deliveredAtDiscard).toEqual([1]);
  });

  it("drops what is held when access to the session is lost", async () => {
    const h = createHarness();
    const { attachment, socket } = h.connect();
    speak(h, attachment);
    speak(h, attachment).final("the second");
    await settle();

    attachment.onSocketClosed(socket, 4401);
    await settle();
    expect(words(h)).toEqual([]);
  });

  it("drops what is held when the session is stopped", async () => {
    const h = createHarness();
    const { attachment } = h.connect();
    speak(h, attachment);
    speak(h, attachment).final("the second");
    await settle();

    h.event("session:stopped");
    await settle();
    expect(words(h)).toEqual([]);
  });

  it("does not hang the call up while something said is still held", async () => {
    const h = createHarness();
    const { attachment, socket } = h.connect();
    attachment.endWhenSpoken(false);
    const first = speak(h, attachment);
    speak(h, attachment).final("wait, one more thing");
    await settle();
    h.event("session:completed", { result: "", error: null });
    await settle();
    first.final("");
    await settle();

    expect(words(h)).toEqual(["wait, one more thing"]);
    expect(socket.ofType("detached")).toEqual([]);
  });
});
