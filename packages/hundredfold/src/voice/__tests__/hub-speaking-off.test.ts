import { describe, expect, it } from "vitest";
import { SPEAKING_RETIRED_REASON } from "../../shared/voice-config.js";
import { SpeakingOffTtsProvider } from "../providers/speaking-off.js";
import { createHarness } from "./hub-harness.js";
import { settle } from "./fakes.js";

/** A call whose config still asks OpenAI to speak: it listens, replies stay as text. */
function speakingOff() {
  const h = createHarness();
  const off = new SpeakingOffTtsProvider("openai", SPEAKING_RETIRED_REASON);
  Object.assign(h.tts, { off: off.off, status: () => off.status() });
  const call = h.connect();
  return { h, ...call };
}

describe("a call with speaking off", () => {
  it("starts, says why, and passes what is heard to the session", async () => {
    const { h, socket, attachment } = speakingOff();
    expect(socket.ofType("ready")[0]).toMatchObject({ tts: { provider: "fake-tts", off: SPEAKING_RETIRED_REASON } });
    expect(socket.ofType("error")).toEqual([]);
    await h.say(attachment, "what is on today");
    expect(h.delivered.map((d) => d.text)).toEqual([expect.stringContaining("what is on today")]);
  });

  it("speaks nothing of a reply, and reports no failure", async () => {
    const { h, socket } = speakingOff();
    await h.reply("One sentence. Another one.");
    expect(h.tts.calls).toEqual([]);
    expect(socket.audio()).toHaveLength(0);
    expect(socket.ofType("segment_start")).toEqual([]);
    expect(socket.ofType("error")).toEqual([]);
    expect(socket.ofType("turn").map((f) => f.state)).not.toContain("speaking");
    expect(h.merges).toEqual([]);
  });

  it("talking while a reply is on its way marks nothing as interrupted", async () => {
    const { h, socket, attachment } = speakingOff();
    await h.say(attachment, "first question");
    h.state.turnRunning = true;
    h.event("session:started");
    h.delta("text", "A long answer that is still being written. ");
    await settle();
    await h.say(attachment, "second question");
    h.event("session:completed", { result: "A long answer that is still being written.", error: null });
    await settle();
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1]!.text).not.toContain("interrupted");
    expect(socket.ofType("stop_playback")).toEqual([]);
    expect(JSON.stringify(h.merges)).not.toContain("interrupted");
  });
});
