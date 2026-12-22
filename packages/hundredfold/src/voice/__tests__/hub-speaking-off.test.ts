import { describe, expect, it } from "vitest";
import { SPEAKING_RETIRED_REASON } from "../../shared/voice-config.js";
import { SpeakingOffTtsProvider } from "../providers/speaking-off.js";
import type { VoiceDecisionView } from "../decision-voice.js";
import { createHarness, SESSION, type Harness } from "./hub-harness.js";
import { settle } from "./fakes.js";

/** A call whose config still asks OpenAI to speak: it listens, replies stay as text. */
function speakingOff(arrange: (h: Harness) => void = () => undefined) {
  const h = createHarness();
  const off = new SpeakingOffTtsProvider("openai", SPEAKING_RETIRED_REASON);
  Object.assign(h.tts, { off: off.off, status: () => off.status() });
  arrange(h);
  const call = h.connect();
  return { h, ...call };
}

const OPEN_DECISION: VoiceDecisionView = {
  id: "dec_000000000001", question: "Which tenants go first?",
  options: [{ n: 1, label: "Affected tenants first" }, { n: 2, label: "Everyone at once" }], recommended: 1, allowOther: true,
};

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

  it("an open decision takes nothing said: it goes to the session, and the card is left to the chat", async () => {
    const { h, socket, attachment } = speakingOff((harness) => { harness.state.open = OPEN_DECISION; });
    await h.say(attachment, "first thing");
    await h.say(attachment, "second thing");
    expect(h.delivered).toHaveLength(2);
    expect(socket.ofType("decision")).toEqual([]);
    expect(socket.ofType("holding")).toEqual([]);
    expect(h.answers).toEqual([]);
  });

  it("announces nothing as missed after the device was away, neither a turn's reply nor the engine's own", async () => {
    const { h, socket, attachment } = speakingOff();
    h.hub.socketClosed(attachment, socket, 1006);
    await h.reply("The deploy finished.");
    h.externalTurn("The background job is done.");
    await settle();
    const back = h.connect();
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 90_000 }));
    await settle();
    expect(back.socket.ofType("ready")).toHaveLength(1);
    expect(back.socket.ofType("missed")).toEqual([]);
    expect(h.tts.calls).toEqual([]);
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
