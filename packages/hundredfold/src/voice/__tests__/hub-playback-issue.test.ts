import { describe, expect, it } from "vitest";
import { createHarness } from "./hub-harness.js";

const issue = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: "playback_issue", kind: "stalled", segmentId: 1, stalledMs: 620, pendingMs: 6100, detail: "play_state=3 track_device=builtin_speaker underruns=0", ...over });

const lines = (h: ReturnType<typeof createHarness>): string[] => [...h.infos, ...h.warnings].filter((line) => line.includes("event=client_playback_issue"));

describe("a client's playback_issue frame", () => {
  it("is logged at warning level with the segment, how long it stalled and what the output reported", () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    attachment.onText(issue());
    expect(h.warnings.filter((line) => line.includes("event=client_playback_issue"))).toHaveLength(1);
    const line = lines(h)[0];
    expect(line).toContain("kind=stalled");
    expect(line).toContain("segment=1");
    expect(line).toContain("stalled_ms=620");
    expect(line).toContain("pending_ms=6100");
    expect(line).toContain("play_state=3");
    expect(line).toContain("client=web");
    // It is only a report: the client is not told anything back, and the session carries on.
    expect(socket.ofType("error")).toHaveLength(0);
  });

  it("logs a recovery as information, not a warning", () => {
    const h = createHarness();
    const { attachment } = h.connect();
    attachment.onText(issue({ kind: "recovered", stalledMs: 700 }));
    expect(h.warnings.some((line) => line.includes("event=client_playback_issue"))).toBe(false);
    expect(h.infos.some((line) => line.includes("event=client_playback_issue") && line.includes("kind=recovered"))).toBe(true);
  });

  it("keeps whatever the client sent short, plain and numeric", () => {
    const h = createHarness();
    const { attachment } = h.connect();
    attachment.onText(issue({ kind: "melted", segmentId: "x", stalledMs: -5, pendingMs: 1e12, detail: `a=b\nsecret="quoted" ${"y".repeat(400)}` }));
    const line = lines(h)[0];
    expect(line).toContain("kind=unknown");
    expect(line).toContain("segment=-1");
    expect(line).toContain("stalled_ms=0");
    expect(line).toContain("pending_ms=3600000");
    expect(line).not.toContain("quoted\"");
    expect(line).not.toContain("\n");
    expect(line.length).toBeLessThan(400);
  });

  it("is ignored before hello like any other frame, and a malformed one does not throw", () => {
    const h = createHarness();
    const { socket, attachment } = h.connect({ hello: false });
    attachment.onText(issue());
    expect(lines(h)).toHaveLength(0);
    expect(socket.ofType("error")).toHaveLength(1);
    const ready = h.connect();
    expect(() => ready.attachment.onText(JSON.stringify({ type: "playback_issue" }))).not.toThrow();
    expect(lines(h)).toHaveLength(1);
  });
});
