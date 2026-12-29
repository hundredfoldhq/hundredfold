import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { StreamDelta } from "../../shared/types.js";
import { OpencodeTurn } from "../../engines/opencode-turn.js";
import { V2RunLines, type V2Event } from "../../engines/opencode-v2-events.js";
import { readChatEvent } from "../../accounts/member-chat-feed.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-partial-opencode-"));
process.env.HUNDREDFOLD_HOME = home;
const dbModule = await import("../../shared/db.js");

let registry: typeof import("../registry.js");
let partial: typeof import("../partial-stream.js");

const SES = "ses_stream";
const MSG = "msg_stream";
const ev = (type: string, data: Record<string, unknown>): V2Event => ({ type, created: 1_700_000_000_000, data: { sessionID: SES, assistantMessageID: MSG, ...data } });
const TOKENS = { input: 3, output: 2, reasoning: 0, cache: { read: 0, write: 0 } };

beforeAll(async () => {
  dbModule.initDb();
  registry = await import("../registry.js");
  partial = await import("../partial-stream.js");
});

describe("an opencode turn through the partial stream", () => {
  it("writes the reasoning and the answer as they come, and tells a member only the words", () => {
    const session = registry.createSession({ engine: "opencode", source: "web", sourceRef: "web:opencode-live", prompt: "q" });
    registry.insertMessage(session.id, "user", "q");
    registry.updateSession(session.id, { status: "running", attemptToken: "live" });
    const writer = partial.createPartialStreamWriter(session.id, "live");
    const lines = new V2RunLines(SES);
    const turn = new OpencodeTurn("");
    const out: StreamDelta[] = [];
    const memberSees: Array<{ type: string; content: string }> = [];
    const events = [
      ev("session.reasoning.delta", { ordinal: 0, delta: "Let me " }),
      ev("session.reasoning.delta", { ordinal: 0, delta: "think." }),
      ev("session.reasoning.ended", { ordinal: 0 }),
      ev("session.text.delta", { ordinal: 0, delta: "Hel" }),
      ev("session.text.delta", { ordinal: 0, delta: "lo." }),
    ];
    const feed = (event: V2Event) => {
      for (const line of lines.linesFor(event)) {
        turn.readLine(line, (delta) => {
          const sent = writer.persist(delta as StreamDelta & { type: "thinking" });
          if (!sent) return;
          out.push(sent);
          const frame = readChatEvent("session:delta", { sessionId: session.id, ...sent });
          if (frame?.kind === "delta") memberSees.push({ type: frame.type, content: frame.content });
        });
      }
    };
    for (const event of events) feed(event);

    // Mid-turn, before the text has ended: the words so far are in the live block and in the sent deltas.
    expect(out.filter((d) => d.type === "text").map((d) => d.content)).toEqual(["Hel", "lo."]);
    expect(out.filter((d) => d.type === "text").map((d) => d.offset)).toEqual([0, 3]);
    expect(memberSees).toEqual([{ type: "text", content: "Hel" }, { type: "text", content: "lo." }]);

    feed(ev("session.text.ended", { ordinal: 0, text: "Hello." }));
    feed(ev("session.step.ended", { finish: "stop", cost: 0, tokens: TOKENS }));
    writer.finish();

    // The thinking never reached the member; the complete text replaced the chunks, so the answer is stored once.
    expect(memberSees.map((d) => d.type)).toEqual(["text", "text", "text_snapshot"]);
    expect(memberSees.at(-1)).toEqual({ type: "text_snapshot", content: "Hello." });
    const rows = registry.getMessages(session.id).slice(1).map((m) => ({ role: m.role, content: m.content }));
    expect(rows).toEqual([{ role: "thinking", content: "Let me think." }, { role: "assistant", content: "Hello." }]);
    expect(turn.result({ code: 0, terminationReason: null, stderr: "" }).result).toBe("Hello.");
  });
});
