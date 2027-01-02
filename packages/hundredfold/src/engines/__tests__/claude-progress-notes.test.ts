import { describe, expect, it } from "vitest";
import { transcriptEntryText } from "../../gateway/external-turns.js";
import { parseSubagentTranscript } from "../../sessions/subagent-transcript.js";

/** A note written as a `thinking` block reads as the assistant's text wherever a transcript is turned into chat. */
const line = (kind: "narration" | "thinking", thinking: string) => {
  const signature = Buffer.from(`\\x12\\x0f\\x08\\x01${kind}\\x18\\x02`).toString("base64");
  return { type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking, signature }] } };
};

describe("progress notes in a Claude transcript", () => {
  it("reads a note as the assistant's text, for a turn synced from the terminal", () => {
    expect(transcriptEntryText(line("narration", "Reading the notes first.\n\n"))).toEqual({ role: "assistant", content: "Reading the notes first." });
  });

  it("reads a note as what a sub-agent said", () => {
    expect(parseSubagentTranscript([JSON.stringify(line("narration", "Counting the lines."))])).toMatchObject([{ text: "Counting the lines." }]);
  });

  it("leaves reasoning and empty notes out", () => {
    expect(transcriptEntryText(line("thinking", "Let me think."))).toBeNull();
    expect(transcriptEntryText(line("narration", ""))).toBeNull();
    expect(parseSubagentTranscript([JSON.stringify(line("thinking", "Let me think."))])).toEqual([]);
  });
});
