import { describe, expect, it } from "vitest";
import { createHarness, OPERATOR, playedAll, type Harness } from "./hub-harness.js";
import { settle } from "./fakes.js";

/** A decision card as the asker's chat carries it: the operator's wire shape. */
function wire(state: "open" | "answered" | "withdrawn" = "open", extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "dec_000000000001",
    target: { kind: "chat", sessionId: "s1" },
    asker: { sessionId: "s1", employee: null },
    question: "Which tenants go first?",
    options: [{ n: 1, label: "Affected tenants first" }, { n: 2, label: "Everyone at once" }, { n: 3, label: "Staging only" }],
    recommended: 2,
    allowOther: true,
    context: null,
    state,
    createdAt: "2026-01-01T00:00:00.000Z",
    viewer: { canAnswer: true },
    ...extra,
  };
}

function putCard(h: Harness, payload = wire()): void {
  h.delta("block", "Decision: ...", { block: { op: "put", block: { id: String(payload.id), type: "decision", version: 1, status: "waiting", title: "Which tenants go first?", payload } } });
}

function patchCard(h: Harness, state: "answered" | "withdrawn", by: unknown = "operator"): void {
  const extra = state === "answered" ? { answer: { option: 1, label: "Affected tenants first", text: null, by, surface: "chat", at: "2026-01-01T00:01:00.000Z" } } : { withdrawn: { reason: "asker", at: "2026-01-01T00:01:00.000Z" } };
  h.delta("block", "Decision: ...", { block: { op: "patch", block: { id: "dec_000000000001", type: "decision", version: 2, status: "done", title: "Which tenants go first?", payload: wire(state, extra) } } });
}

const decisionFrames = (socket: { ofType(type: string): Array<Record<string, unknown>> }) => socket.ofType("decision");
const phases = (socket: { ofType(type: string): Array<Record<string, unknown>> }) => decisionFrames(socket).map((f) => f.phase);
const reply = (attachment: { onText(raw: string): void }, decisionId: string, answer: string) =>
  attachment.onText(JSON.stringify({ type: "decision_reply", decisionId, reply: answer }));

/** The session asks in a turn that ends straight after, as the tool's hint tells it to. */
async function ask(h: Harness): Promise<void> {
  h.event("session:started");
  putCard(h);
  h.event("session:completed", { result: "", error: null });
  await settle();
}

const ID = "dec_000000000001";

describe("a decision asked in a call", () => {
  it("is read out after the turn that asked it, and the client is told it is listening", async () => {
    const h = createHarness();
    const { socket } = h.connect();
    h.event("session:started");
    h.delta("text", "Let me ask you something.");
    putCard(h);
    await settle();
    // The turn is still running: nothing of the decision is spoken yet, so the turn's own speech is never cut.
    expect(h.tts.calls.filter((line) => line.includes("tenants"))).toEqual([]);
    expect(decisionFrames(socket)).toEqual([]);
    h.event("session:completed", { result: "Let me ask you something.", error: null });
    await settle();
    expect(h.tts.calls).toEqual([
      "Let me ask you something.",
      "Which tenants go first?",
      "One: Affected tenants first.",
      "Two: Everyone at once.",
      "Three: Staging only.",
      "I'd go with option 2, Everyone at once.",
      "Or say something else.",
    ]);
    expect(decisionFrames(socket)).toEqual([{ type: "decision", decisionId: ID, phase: "listening", question: "Which tenants go first?" }]);
  });

  it("is read out at once when no turn is running", async () => {
    const h = createHarness();
    const { socket } = h.connect();
    putCard(h);
    await settle();
    expect(phases(socket)).toEqual(["listening"]);
    expect(h.tts.calls[0]).toBe("Which tenants go first?");
  });

  it("is answered by a spoken option, a confirmation and a yes, and none of it reaches the session as a message", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await ask(h);
    await h.say(attachment, "the second one");
    expect(h.tts.calls.at(-1)).toBe("Send: option 2, Everyone at once?");
    expect(decisionFrames(socket).at(-1)).toEqual({
      type: "decision", decisionId: ID, phase: "confirm", question: "Which tenants go first?", choice: { option: 2, label: "Everyone at once", text: null },
    });
    expect(h.answers).toEqual([]);
    await h.say(attachment, "Yes.");
    expect(h.answers).toEqual([{ id: ID, body: { option: 2 } }]);
    expect(h.tts.calls.at(-1)).toBe("Sent.");
    expect(decisionFrames(socket).at(-1)).toMatchObject({ phase: "idle", resolved: "answered", by: "operator" });
    expect(h.delivered).toEqual([]);
  });

  it("is never followed by a reply the words interrupted: the confirmation is the last thing spoken before the yes", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await ask(h);
    // The read-out has been heard in full, so what the operator says next interrupts nothing that is playing.
    playedAll(socket, attachment);
    h.tts.calls.length = 0;
    socket.clear();
    // An unrelated turn is writing a reply while the operator starts to answer over it: the reply's sentences are held, nothing of it played.
    h.state.turnRunning = true;
    h.event("session:started");
    h.vad().start();
    h.audio(attachment, 10);
    h.delta("text", "Meanwhile the build finished. Everything is green. ");
    await settle();
    expect(socket.ofType("segment_start")).toHaveLength(0);
    h.vad().end();
    h.stt.last().final("the second one");
    await settle();
    // The utterance was the decision's, so it went no further; what it held back answered what came before it.
    expect(h.delivered).toEqual([]);
    expect(h.tts.calls).toEqual(["Send: option 2, Everyone at once?"]);
    h.event("session:completed", { result: "Meanwhile the build finished. Everything is green.", error: null });
    await settle();
    expect(h.tts.calls).toEqual(["Send: option 2, Everyone at once?"]);
    await h.say(attachment, "Yes.");
    expect(h.answers).toEqual([{ id: ID, body: { option: 2 } }]);
  });

  it("takes free text in the operator's own words, confirmed before it is sent", async () => {
    const h = createHarness();
    const { attachment } = h.connect();
    await ask(h);
    await h.say(attachment, "Do the big customers first");
    expect(h.tts.calls.at(-1)).toBe("Send as your answer: 'Do the big customers first'?");
    expect(h.answers).toEqual([]);
    await h.say(attachment, "yeah");
    expect(h.answers).toEqual([{ id: ID, body: { text: "Do the big customers first" } }]);
    expect(h.delivered).toEqual([]);
  });

  it("is answered by a tap on Yes exactly as by the spoken word", async () => {
    const spoken = createHarness();
    const s = spoken.connect();
    await ask(spoken);
    await spoken.say(s.attachment, "two");
    await spoken.say(s.attachment, "yes");

    const tapped = createHarness();
    const t = tapped.connect();
    await ask(tapped);
    await tapped.say(t.attachment, "two");
    reply(t.attachment, ID, "yes");
    await settle();

    expect(tapped.answers).toEqual(spoken.answers);
    expect(tapped.answers).toEqual([{ id: ID, body: { option: 2 } }]);
    expect(tapped.tts.calls).toEqual(spoken.tts.calls);
    expect(decisionFrames(t.socket)).toEqual(decisionFrames(s.socket));
    expect(tapped.delivered).toEqual([]);
  });

  it("reads the options again after a no, whether spoken or tapped, and sends nothing", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await ask(h);
    const readOut = h.tts.calls.length;
    await h.say(attachment, "option one");
    await h.say(attachment, "no");
    expect(h.tts.calls.slice(readOut + 1)).toEqual(h.tts.calls.slice(0, readOut));
    await h.say(attachment, "option three");
    reply(attachment, ID, "no");
    await settle();
    expect(phases(socket)).toEqual(["listening", "confirm", "listening", "confirm", "listening"]);
    expect(h.answers).toEqual([]);
  });

  it("is left open on a cancel, after which the conversation is the session's again", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await ask(h);
    await h.say(attachment, "decide later");
    expect(h.tts.calls.at(-1)).toBe("OK, it's still open.");
    expect(phases(socket).at(-1)).toBe("idle");
    expect(h.delivered).toEqual([]);
    await h.say(attachment, "what is the weather like");
    expect(h.delivered.map((d) => d.text)).toEqual(["what is the weather like"]);
    // A yes now is not an answer to anything.
    await h.say(attachment, "yes");
    expect(h.answers).toEqual([]);
    expect(h.delivered.map((d) => d.text)).toEqual(["what is the weather like", "yes"]);
    // It comes back on request.
    await h.say(attachment, "read the options");
    expect(phases(socket).at(-1)).toBe("listening");
    expect(h.delivered).toHaveLength(2);
  });

  it("is left open on a tap on Cancel, decide later", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await ask(h);
    await h.say(attachment, "two");
    reply(attachment, ID, "cancel");
    await settle();
    expect(h.tts.calls.at(-1)).toBe("OK, it's still open.");
    expect(phases(socket).at(-1)).toBe("idle");
    expect(h.answers).toEqual([]);
  });

  it("is never answered without a yes for the choice the confirmation named", async () => {
    const h = createHarness();
    const { attachment } = h.connect();
    await ask(h);
    await h.say(attachment, "option two");
    // Neither a different option, nor words that only sound agreeable, change the choice or send it.
    await h.say(attachment, "option three");
    await h.say(attachment, "okay sure");
    await h.say(attachment, "go ahead");
    expect(h.answers).toEqual([]);
    await h.say(attachment, "yes");
    expect(h.answers).toEqual([{ id: ID, body: { option: 2 } }]);
  });

  it("drops a pending choice when the decision is answered elsewhere, says so, and a late yes sends nothing", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await ask(h);
    await h.say(attachment, "option two");
    patchCard(h, "answered");
    await settle();
    expect(h.tts.calls.at(-1)).toBe("That was answered by you.");
    expect(decisionFrames(socket).at(-1)).toEqual({ type: "decision", decisionId: ID, phase: "idle", question: "Which tenants go first?", resolved: "answered", by: "operator" });
    reply(attachment, ID, "yes");
    await h.say(attachment, "yes");
    expect(h.answers).toEqual([]);
    // The spoken yes is then just a message to the session.
    expect(h.delivered.map((d) => d.text)).toEqual(["yes"]);
  });

  it("names a member who answered elsewhere, and a withdrawal as one", async () => {
    const answered = createHarness();
    const a = answered.connect();
    await ask(answered);
    patchCard(answered, "answered", { name: "Dana" });
    await settle();
    expect(answered.tts.calls.at(-1)).toBe("That was answered by Dana.");
    expect(decisionFrames(a.socket).at(-1)).toMatchObject({ phase: "idle", resolved: "answered", by: "Dana" });

    const withdrawn = createHarness();
    const w = withdrawn.connect();
    await ask(withdrawn);
    patchCard(withdrawn, "withdrawn");
    await settle();
    expect(withdrawn.tts.calls.at(-1)).toBe("That decision was withdrawn.");
    expect(decisionFrames(w.socket).at(-1)).toMatchObject({ phase: "idle", resolved: "withdrawn" });
  });

  it("does not announce the call's own answer as one from elsewhere", async () => {
    const h = createHarness();
    const { attachment } = h.connect();
    await ask(h);
    await h.say(attachment, "two");
    // The service writes the card's patch as it records the answer.
    h.state.onAnswer = () => patchCard(h, "answered");
    await h.say(attachment, "yes");
    expect(h.tts.calls.filter((line) => line.startsWith("That was answered"))).toEqual([]);
    expect(h.tts.calls.at(-1)).toBe("Sent.");
  });

  it("ignores a stale decision_reply: not pending, not confirming, or malformed, and never answers an error frame", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    // Nothing asked yet.
    reply(attachment, ID, "yes");
    await ask(h);
    // Listening, not confirming: a stale Yes or Cancel tap changes nothing, and the call still takes the next answer.
    reply(attachment, ID, "yes");
    reply(attachment, ID, "cancel");
    await settle();
    expect(phases(socket)).toEqual(["listening"]);
    expect(h.answers).toEqual([]);
    await h.say(attachment, "two");
    expect(phases(socket)).toEqual(["listening", "confirm"]);
    const spoken = h.tts.calls.length;
    // The confirmation is for another decision.
    reply(attachment, "dec_00000000ffff", "yes");
    attachment.onText(JSON.stringify({ type: "decision_reply", decisionId: ID, reply: "send it now" }));
    attachment.onText(JSON.stringify({ type: "decision_reply", reply: "yes" }));
    await settle();
    expect(h.answers).toEqual([]);
    expect(h.tts.calls).toHaveLength(spoken);
    // The decision is resolved elsewhere, then the tap lands.
    patchCard(h, "answered");
    await settle();
    reply(attachment, ID, "yes");
    await settle();
    expect(h.answers).toEqual([]);
    expect(socket.ofType("error")).toEqual([]);
  });

  it("refuses nothing the session did not ask: another session's card is not read", async () => {
    const h = createHarness();
    const { socket } = h.connect();
    putCard(h, wire("open", { asker: { sessionId: "another-session", employee: null } }));
    await settle();
    expect(decisionFrames(socket)).toEqual([]);
    expect(h.tts.calls).toEqual([]);
  });

  it("is not read to a member, who cannot answer a chat decision", async () => {
    const h = createHarness();
    const { socket } = h.connect({ principal: { kind: "member", userId: "u1", userSessionId: "us1" } });
    putCard(h);
    await settle();
    expect(decisionFrames(socket)).toEqual([]);
    expect(h.tts.calls).toEqual([]);
  });

  it("says so, and leaves it open, when the answer is refused because the session is gone", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await ask(h);
    h.state.answerResult = { ok: false, code: "decision_asker_gone" };
    await h.say(attachment, "two");
    await h.say(attachment, "yes");
    expect(h.tts.calls.slice(-2)).toEqual(["That session is gone, so it couldn't be sent.", "The decision is still open."]);
    expect(phases(socket).at(-1)).toBe("idle");
  });

  it("is read when a client that was away comes back", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    attachment.onSocketClosed(socket, 1006);
    putCard(h);
    await settle();
    expect(h.tts.calls).toEqual([]);
    const back = h.connect({ resuming: true });
    await settle();
    expect(phases(back.socket)).toEqual(["listening"]);
    expect(h.tts.calls[0]).toBe("Which tenants go first?");
  });

  it("is not read at all where the gateway offers no answering", async () => {
    const h = createHarness();
    delete (h.deps as { decisions?: unknown }).decisions;
    const { socket } = h.connect({ principal: OPERATOR });
    putCard(h);
    await settle();
    expect(decisionFrames(socket)).toEqual([]);
    expect(h.tts.calls).toEqual([]);
  });
});

const OPEN_VIEW = {
  id: ID, question: "Which tenants go first?",
  options: [{ n: 1, label: "Affected tenants first" }, { n: 2, label: "Everyone at once" }, { n: 3, label: "Staging only" }],
  recommended: 2, allowOther: true,
};

describe("a decision already open when the call starts", () => {
  it("is read out once the client is up, and the call listens for the answer", async () => {
    const h = createHarness();
    h.state.open = OPEN_VIEW;
    const { socket, attachment } = h.connect();
    await settle();
    expect(socket.ofType("ready")).toHaveLength(1);
    expect(h.tts.calls).toEqual([
      "Which tenants go first?", "One: Affected tenants first.", "Two: Everyone at once.", "Three: Staging only.",
      "I'd go with option 2, Everyone at once.", "Or say something else.",
    ]);
    expect(decisionFrames(socket)).toEqual([{ type: "decision", decisionId: ID, phase: "listening", question: "Which tenants go first?" }]);
    // It is answered exactly as one asked in the call is.
    await h.say(attachment, "two");
    await h.say(attachment, "yes");
    expect(h.answers).toEqual([{ id: ID, body: { option: 2 } }]);
    expect(h.delivered).toEqual([]);
  });

  it("is not read when it was answered or withdrawn before the call, and nothing is listened for", async () => {
    const h = createHarness();
    h.state.open = null;
    const { socket, attachment } = h.connect();
    await settle();
    expect(h.tts.calls).toEqual([]);
    expect(decisionFrames(socket)).toEqual([]);
    // What is said is ordinary conversation.
    await h.say(attachment, "two");
    expect(h.delivered.map((d) => d.text)).toEqual(["two"]);
  });

  it("is not read when it is resolved while a turn is still running, and a call that resumes does not read it twice", async () => {
    const h = createHarness();
    h.state.open = OPEN_VIEW;
    h.state.turnRunning = true;
    const { socket } = h.connect();
    await settle();
    // The session's turn is running: the read-out waits behind it, so the turn's speech is never cut.
    expect(h.tts.calls).toEqual([]);
    patchCard(h, "answered", { name: "Dana" });
    h.event("session:completed", { result: "", error: null });
    await settle();
    expect(h.tts.calls).toEqual([]);
    expect(decisionFrames(socket)).toEqual([]);

    const again = createHarness();
    again.state.open = OPEN_VIEW;
    const first = again.connect();
    await settle();
    const spoken = again.tts.calls.length;
    first.attachment.onSocketClosed(first.socket, 1006);
    const back = again.connect({ resuming: true });
    await settle();
    expect(again.tts.calls.length).toBe(spoken);
    expect(phases(back.socket)).toEqual(["listening"]);
  });

  it("is read out for the operator only, not for a member's call", async () => {
    const h = createHarness();
    h.state.open = OPEN_VIEW;
    const { socket } = h.connect({ principal: { kind: "member", userId: "usr_1", userSessionId: "u1" } });
    await settle();
    expect(h.tts.calls).toEqual([]);
    expect(decisionFrames(socket)).toEqual([]);
  });
});

describe("a decision listening with Other allowed", () => {
  it("never takes a bare yes, no or cancel as free text, and sends nothing", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await ask(h);
    const spoken = h.tts.calls.length;
    await h.say(attachment, "yes");
    await h.say(attachment, "no");
    expect(h.tts.calls.slice(spoken)).toEqual(Array(2).fill("Say 1, 2 or 3 to choose, say something else, or cancel."));
    expect(h.answers).toEqual([]);
    expect(h.delivered).toEqual([]);
    expect(phases(socket)).toEqual(["listening"]);
    await h.say(attachment, "cancel");
    expect(h.tts.calls.at(-1)).toBe("OK, it's still open.");
    expect(phases(socket).at(-1)).toBe("idle");
    expect(h.answers).toEqual([]);
  });

  it("leaves a hang-up phrase to the session, as it is with no decision, and never answers with it", async () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    await ask(h);
    await h.say(attachment, "goodbye hang up");
    expect(h.delivered.map((d) => d.text)).toEqual(["goodbye hang up"]);
    expect(h.answers).toEqual([]);
    expect(phases(socket)).toEqual(["listening"]);
    // The same while a choice is being confirmed.
    await h.say(attachment, "two");
    await h.say(attachment, "bye");
    expect(h.delivered.map((d) => d.text)).toEqual(["goodbye hang up", "bye"]);
    expect(h.answers).toEqual([]);
    expect(phases(socket).at(-1)).toBe("confirm");
  });
});
