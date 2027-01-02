import { describe, expect, it } from "vitest";
import { createHarness } from "./hub-harness.js";
import { settle } from "./fakes.js";

const bargeIn = (segmentId: number) => JSON.stringify({ type: "barge_in", segmentId, playedMs: 0 });

describe("a tone the reply asks for", () => {
  it("goes to the speech provider with its one sentence, and into nothing the client is sent or the chat keeps", async () => {
    const h = createHarness();
    const { socket } = h.connect();
    h.event("session:started");
    h.delta("text", "It is done. ");
    h.delta("tone", "happy");
    h.delta("text", "All of it ");
    h.delta("text", "passed! Next is the deploy.\n- ");
    h.delta("tone", "sad");
    h.delta("text", "One item failed.");
    h.event("session:completed", { result: "It is done. All of it passed! Next is the deploy.\n- One item failed.", error: null });
    await settle();
    const said = ["It is done.", "All of it passed!", "Next is the deploy.", "One item failed."];
    expect(h.tts.calls).toEqual(said);
    expect(h.tts.tones).toEqual([undefined, "happy", undefined, "sad"]);
    expect(socket.ofType("segment_start").map((frame) => frame.text)).toEqual(said);
    expect(h.merges.at(-1)!.patch).toEqual({ voice: { spokenText: said.join(" ") } });
  });

  it("is kept when the sentence is said again after a noise cut it off", async () => {
    const h = createHarness();
    const { attachment } = h.connect();
    h.event("session:started");
    h.delta("tone", "sad");
    h.delta("text", "It is gone. ");
    await settle();
    attachment.onText(bargeIn(1));
    h.clock.advance(60_000);
    await settle();
    expect(h.tts.calls).toEqual(["It is gone.", "It is gone."]);
    expect(h.tts.tones).toEqual(["sad", "sad"]);
  });

  it("with nothing after it, or one nobody knows, changes nothing", async () => {
    const h = createHarness();
    h.connect();
    h.event("session:started");
    h.delta("tone", "excited");
    h.delta("text", "It works. ");
    h.delta("tone", "happy");
    h.event("session:completed", { result: "It works.", error: null });
    await settle();
    expect(h.tts.calls).toEqual(["It works."]);
    expect(h.tts.tones).toEqual([undefined]);
  });
});
