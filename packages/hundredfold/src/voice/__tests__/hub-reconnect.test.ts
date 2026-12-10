import { describe, expect, it } from "vitest";
import { VOICE_KEEPALIVE_MS } from "../../shared/gateway-events.js";
import { RESUME_WINDOW_MS } from "../hub.js";
import { createHarness, OPERATOR, SESSION, type Harness } from "./hub-harness.js";
import { FakeSocket, settle } from "./fakes.js";

/** The client answers every ws ping at once, as a live browser or native socket does. */
function answerPings(h: Harness, c: ReturnType<Harness["connect"]>, intervals: number): void {
  for (let i = 0; i < intervals; i += 1) {
    h.clock.advance(VOICE_KEEPALIVE_MS);
    c.attachment.onPong(c.socket);
  }
}

describe("ping and pong", () => {
  it("ready says the gateway answers a ping", () => {
    const h = createHarness();
    const { socket } = h.connect();
    expect(socket.ofType("ready")[0]).toMatchObject({ keepaliveMs: VOICE_KEEPALIVE_MS, ping: true });
  });

  it("a ping is answered at once with the same id", () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    attachment.onText(h.json({ type: "ping", id: 41 }));
    attachment.onText(h.json({ type: "ping", id: 0 }));
    attachment.onText(h.json({ type: "ping", id: -3 }));
    expect(socket.ofType("pong")).toEqual([{ type: "pong", id: 41 }, { type: "pong", id: 0 }, { type: "pong", id: -3 }]);
    expect(socket.ofType("error")).toHaveLength(0);
  });

  it("an id that is not a finite integer is a bad frame, as any malformed frame is, and gets no pong", () => {
    const h = createHarness();
    const { socket, attachment } = h.connect();
    for (const id of ["7", 1.5, null, true, {}, [1]]) attachment.onText(h.json({ type: "ping", id }));
    attachment.onText(h.json({ type: "ping" }));
    attachment.onText('{"type":"ping","id":1e999}');
    expect(socket.ofType("pong")).toHaveLength(0);
    expect(socket.ofType("error").map((f) => f.code)).toEqual(new Array(8).fill("bad_frame"));
    // The connection carries on.
    attachment.onText(h.json({ type: "ping", id: 2 }));
    expect(socket.ofType("pong")).toEqual([{ type: "pong", id: 2 }]);
  });

  it("before hello it is refused like any other frame", () => {
    const h = createHarness();
    const { socket, attachment } = h.connect({ hello: false });
    attachment.onText(h.json({ type: "ping", id: 1 }));
    expect(socket.ofType("pong")).toHaveLength(0);
    expect(socket.ofType("error").map((f) => f.code)).toEqual(["bad_frame"]);
  });
});

describe("a socket that stops answering ws pings", () => {
  it("is pinged every interval, alongside the keepalive frame", () => {
    const h = createHarness();
    const c = h.connect();
    answerPings(h, c, 4);
    expect(c.socket.pings).toBe(4);
    expect(c.socket.ofType("keepalive")).toHaveLength(4);
  });

  it("with no answer for three intervals is terminated and the attachment is suspended, as a lost connection is", async () => {
    const h = createHarness();
    const c = h.connect();
    h.clock.advance(VOICE_KEEPALIVE_MS * 2);
    expect(c.socket.terminated).toBe(false);
    expect(c.attachment.suspended).toBe(false);
    h.clock.advance(VOICE_KEEPALIVE_MS);
    expect(c.socket.terminated).toBe(true);
    expect(c.attachment.suspended).toBe(true);
    // Nothing keeps pinging a dead socket.
    const pings = c.socket.pings;
    h.clock.advance(VOICE_KEEPALIVE_MS * 5);
    expect(c.socket.pings).toBe(pings);
  });

  it("starts the resume window: it holds for ten minutes, then ends", () => {
    const h = createHarness();
    const c = h.connect();
    h.clock.advance(VOICE_KEEPALIVE_MS * 3);
    expect(h.hub.get(SESSION)).toBe(c.attachment);
    h.clock.advance(RESUME_WINDOW_MS - 1);
    expect(h.hub.get(SESSION)).toBe(c.attachment);
    h.clock.advance(1);
    expect(h.hub.get(SESSION)).toBeUndefined();
    expect(h.clock.pending()).toBe(0);
  });

  it("keeps what it was sent and never played, for the resume", async () => {
    const h = createHarness();
    const c = h.connect();
    h.state.replyMessage = "assistant-3";
    await h.reply("It is done. Two things changed.");
    h.clock.advance(VOICE_KEEPALIVE_MS * 3);
    expect(c.socket.terminated).toBe(true);
    const back = h.connect({ resuming: true });
    expect(back.attachment).toBe(c.attachment);
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 30_000 }));
    await settle();
    expect(back.socket.ofType("missed")).toEqual([{ type: "missed", messageIds: ["assistant-3"] }]);
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["It is done.", "Two things changed."]);
  });

  it("is never terminated while it answers, however long the connection runs", () => {
    const h = createHarness();
    const c = h.connect();
    answerPings(h, c, 60);
    expect(c.socket.terminated).toBe(false);
    expect(c.attachment.suspended).toBe(false);
  });

  it("is terminated three intervals after its last answer, not after the first miss", () => {
    const h = createHarness();
    const c = h.connect();
    answerPings(h, c, 5);
    h.clock.advance(VOICE_KEEPALIVE_MS * 2);
    expect(c.socket.terminated).toBe(false);
    c.attachment.onPong(c.socket);
    h.clock.advance(VOICE_KEEPALIVE_MS * 2);
    expect(c.socket.terminated).toBe(false);
    h.clock.advance(VOICE_KEEPALIVE_MS);
    expect(c.socket.terminated).toBe(true);
  });

  it("a gateway that was itself stalled past the limit does not drop a client whose answer it has not yet read", () => {
    const h = createHarness();
    const c = h.connect();
    // The event loop was blocked for a minute: the first tick fires late, with the client's pong still unread.
    (h.clock as unknown as { time: number }).time += 60_000;
    h.clock.advance(VOICE_KEEPALIVE_MS);
    expect(c.socket.terminated).toBe(false);
    expect(c.attachment.suspended).toBe(false);
    c.attachment.onPong(c.socket);
    h.clock.advance(VOICE_KEEPALIVE_MS * 2);
    c.attachment.onPong(c.socket);
    h.clock.advance(VOICE_KEEPALIVE_MS);
    expect(c.socket.terminated).toBe(false);
  });

  it("the same after a long healthy run: answers already read reset the count, so a late stalled tick waits for the next one", () => {
    const h = createHarness();
    const c = h.connect();
    answerPings(h, c, 6);
    // Blocked for a minute after six answered intervals: one ping is unanswered, not seven.
    (h.clock as unknown as { time: number }).time += 60_000;
    h.clock.advance(VOICE_KEEPALIVE_MS);
    expect(c.socket.terminated).toBe(false);
    expect(c.attachment.suspended).toBe(false);
    c.attachment.onPong(c.socket);
    h.clock.advance(VOICE_KEEPALIVE_MS * 2);
    expect(c.socket.terminated).toBe(false);
  });

  it("a late close of the terminated socket does not restart the window or touch a returned client", () => {
    const h = createHarness();
    const c = h.connect();
    h.clock.advance(VOICE_KEEPALIVE_MS * 3);
    h.clock.advance(RESUME_WINDOW_MS - 1000);
    // ws reports the close of the socket it terminated.
    h.hub.socketClosed(c.attachment, c.socket, 1006);
    h.clock.advance(1000);
    expect(h.hub.get(SESSION)).toBeUndefined();

    const d = h.connect();
    h.clock.advance(VOICE_KEEPALIVE_MS * 3);
    const back = h.connect();
    h.hub.socketClosed(d.attachment, d.socket, 1006);
    expect(back.attachment.suspended).toBe(false);
  });

  it("an answer from an old socket does not keep the new one alive", () => {
    const h = createHarness();
    const first = h.connect();
    h.clock.advance(VOICE_KEEPALIVE_MS);
    const back = h.connect({ resuming: true });
    for (let i = 0; i < 2; i += 1) {
      h.clock.advance(VOICE_KEEPALIVE_MS);
      first.attachment.onPong(first.socket);
    }
    expect(back.socket.terminated).toBe(false);
    h.clock.advance(VOICE_KEEPALIVE_MS);
    first.attachment.onPong(first.socket);
    expect(back.socket.terminated).toBe(true);
  });

  it("a socket that cannot ping is left to the keepalive frame and the transport", () => {
    const h = createHarness();
    const socket = new FakeSocket();
    (socket as { ping?: unknown }).ping = undefined;
    const attachment = h.hub.attach(socket, { sessionId: SESSION, principal: OPERATOR });
    attachment!.onText(h.json({ type: "hello", protocol: 1, mode: "hands-free", client: "web" }));
    h.clock.advance(VOICE_KEEPALIVE_MS * 10);
    expect(socket.terminated).toBe(false);
    expect(attachment!.suspended).toBe(false);
  });
});

describe("coming back before the gateway noticed the loss", () => {
  it("the same principal adopts its own attachment, never 4409, with the old socket still looking open", () => {
    const h = createHarness();
    const first = h.connect();
    expect(first.socket.readyState).toBe(1);
    const back = h.connect({ resuming: true });
    expect(back.attachment).toBe(first.attachment);
    expect(back.socket.closed).toBeNull();
    expect(back.socket.ofType("ready")).toHaveLength(1);
    expect(first.socket.closed?.code).not.toBe(4409);
  });

  it("a different principal still gets 4409, and the holder is undisturbed", () => {
    const h = createHarness();
    const first = h.connect({ principal: { kind: "member", userId: "u-1", userSessionId: "a" } });
    const other = h.connect({ principal: { kind: "member", userId: "u-2", userSessionId: "b" }, resuming: true });
    expect(other.attachment).toBeNull();
    expect(other.socket.closed).toEqual({ code: 4409, reason: "in_use" });
    expect(first.socket.closed).toBeNull();
    expect(first.attachment.suspended).toBe(false);
  });

  it("an operator never adopts a member's attachment", () => {
    const h = createHarness();
    h.connect({ principal: { kind: "member", userId: "u-1", userSessionId: "a" } });
    const operator = h.connect({ principal: OPERATOR, resuming: true });
    expect(operator.attachment).toBeNull();
    expect(operator.socket.closed?.code).toBe(4409);
  });
});

describe("replies finished into a connection that was already dead", () => {
  it("a reply streamed fully into the dead socket is spoken once after resume, in missed, and not again", async () => {
    const h = createHarness();
    const first = h.connect();
    h.state.replyMessage = "assistant-1";
    await h.reply("The build passed. Nothing failed.");
    const back = h.connect({ resuming: true });
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 5_000 }));
    await settle();
    expect(back.socket.ofType("missed")).toEqual([{ type: "missed", messageIds: ["assistant-1"] }]);
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["The build passed.", "Nothing failed."]);
    // A second resume (or a later drop with the reply played) says nothing of it again.
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 5_000 }));
    await settle();
    expect(back.socket.ofType("missed")).toHaveLength(1);
    expect(back.socket.ofType("segment_start")).toHaveLength(2);
    expect(first.socket.ofType("missed")).toHaveLength(0);
  });

  it("two replies finished into the dead socket are both kept, oldest first", async () => {
    const h = createHarness();
    h.connect();
    h.state.replyMessage = "assistant-1";
    await h.reply("Old reply one. Old reply two.");
    h.state.replyMessage = "assistant-2";
    h.clock.advance(2_000);
    await h.reply("Newer reply.");
    const back = h.connect({ resuming: true });
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 5_000 }));
    await settle();
    const spoken = back.socket.ofType("segment_start").map((f) => f.text);
    expect(spoken).toContain("Newer reply.");
    expect(spoken).toEqual(expect.arrayContaining(["Old reply one.", "Old reply two."]));
    expect(spoken.indexOf("Old reply one.")).toBeLessThan(spoken.indexOf("Newer reply."));
    expect(spoken).toHaveLength(3);
    expect(back.socket.ofType("missed")[0].messageIds).toHaveLength(2);
  });
});

describe("a reply cut off by a newer one while the client was, or was not, there to be told", () => {
  it("one the client was told about (it was heard from afterwards) is not spoken again after a later loss", async () => {
    const h = createHarness();
    const first = h.connect();
    await h.reply("Old reply one. Old reply two.");
    h.clock.advance(2_000);
    await h.reply("Newer reply.");
    // The client got the stop and the new reply: it is audibly there.
    h.clock.advance(1_000);
    h.audio(first.attachment, 1);
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    const back = h.connect();
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 5_000 }));
    await settle();
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["Newer reply."]);
  });
});

describe("a reply cut off by a newer one, the client heard from at the same instant or by text", () => {
  it("heard from in the very moment of the cut counts as told, so a later loss does not replay the cut reply", async () => {
    const h = createHarness();
    const first = h.connect();
    await h.reply("Old reply one. Old reply two.");
    h.clock.advance(2_000);
    await h.reply("Newer reply.");
    h.audio(first.attachment, 1);
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    const back = h.connect();
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 5_000 }));
    await settle();
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["Newer reply."]);
  });

  it("a text frame from the client counts as hearing from it, as audio does", async () => {
    const h = createHarness();
    const first = h.connect();
    await h.reply("Old reply one. Old reply two.");
    h.clock.advance(2_000);
    await h.reply("Newer reply.");
    h.clock.advance(1_000);
    first.attachment.onText(h.json({ type: "ping", id: 1 }));
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    const back = h.connect();
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 5_000 }));
    await settle();
    expect(back.socket.ofType("segment_start").map((f) => f.text)).toEqual(["Newer reply."]);
  });
});

describe("what the user was saying when the connection was lost", () => {
  it("an utterance still open (no end of speech) is discarded, never sent to the engine, even if a final comes", async () => {
    const h = createHarness();
    const first = h.connect();
    const vad = h.vad();
    vad.start();
    h.audio(first.attachment, 10);
    h.stt.last().partial("please delete the");
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    h.stt.last().final("please delete the");
    await settle();
    const back = h.connect({ resuming: true });
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 5_000 }));
    await settle();
    expect(h.delivered).toEqual([]);
    expect(back.socket.ofType("transcript")).toEqual([]);
  });

  it("the same when the old socket is replaced by a resume that arrives first", async () => {
    const h = createHarness();
    const first = h.connect();
    h.vad().start();
    h.audio(first.attachment, 10);
    const back = h.connect({ resuming: true });
    h.stt.streams.forEach((stream) => stream.final("half a sentence"));
    await settle();
    expect(h.delivered).toEqual([]);
    // What is said after coming back is heard normally.
    await h.say(back.attachment, "I am back");
    expect(h.delivered.map((d) => d.text)).toEqual(["I am back"]);
  });

  it("an utterance whose end of speech was already heard is sent once", async () => {
    const h = createHarness();
    const first = h.connect();
    const vad = h.vad();
    vad.start();
    h.audio(first.attachment, 10);
    vad.end();
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    expect(h.delivered).toEqual([]);
    h.stt.last().final("run the tests");
    await settle();
    expect(h.delivered.map((d) => d.text)).toEqual(["run the tests"]);
    // Coming back adds nothing, and does not send it again.
    const back = h.connect({ resuming: true });
    back.attachment.onText(h.json({ type: "resume", suspendedMs: 5_000 }));
    await settle();
    expect(h.delivered.map((d) => d.text)).toEqual(["run the tests"]);
  });

  it("a final that arrives after the client came back is still sent once", async () => {
    const h = createHarness();
    const first = h.connect();
    const vad = h.vad();
    vad.start();
    h.audio(first.attachment, 10);
    vad.end();
    const slow = h.stt.last();
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    const back = h.connect();
    slow.final("run the tests");
    await settle();
    expect(h.delivered.map((d) => d.text)).toEqual(["run the tests"]);
    expect(back.attachment).toBe(first.attachment);
  });

  it("is not sent when the attachment ends before the final comes", async () => {
    const h = createHarness();
    const first = h.connect();
    const vad = h.vad();
    vad.start();
    h.audio(first.attachment, 10);
    vad.end();
    const slow = h.stt.last();
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    expect(slow.aborted).toBe(false);
    // The window runs out well before the recogniser would give up on its own.
    first.attachment.expire();
    expect(h.hub.get(SESSION)).toBeUndefined();
    // The recogniser is let go with the attachment, not left running.
    expect(slow.aborted).toBe(true);
    slow.final("too late");
    await settle();
    expect(h.delivered).toEqual([]);
  });

  it("with one utterance ended and another begun, the ended one is sent once and the open one never", async () => {
    const h = createHarness();
    const first = h.connect();
    const vad = h.vad();
    vad.start();
    h.audio(first.attachment, 10);
    vad.end();
    const ended = h.stt.last();
    vad.start();
    h.audio(first.attachment, 10);
    const open = h.stt.last();
    expect(open).not.toBe(ended);
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    open.final("half of another thing");
    ended.final("the finished thing");
    await settle();
    expect(h.delivered.map((d) => d.text)).toEqual(["the finished thing"]);
  });

  it("an utterance whose end was heard but is still in its end hold is sent once, not discarded as open", async () => {
    const h = createHarness();
    const first = h.connect();
    const vad = h.vad();
    vad.start();
    h.audio(first.attachment, 10);
    const stream = h.stt.last();
    stream.partial("and then");
    vad.end();
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    stream.final("and then");
    await settle();
    expect(h.delivered.map((d) => d.text)).toEqual(["and then"]);
  });

  it("a pause (4000) after a lost connection and a return drops what the lost connection left awaiting a final", async () => {
    const h = createHarness();
    const first = h.connect();
    const vad = h.vad();
    vad.start();
    h.audio(first.attachment, 10);
    vad.end();
    const old = h.stt.last();
    h.hub.socketClosed(first.attachment, first.socket, 1006);
    const second = h.connect({ resuming: true });
    h.hub.socketClosed(second.attachment, second.socket, 4000);
    old.final("run the tests");
    await settle();
    expect(h.delivered).toEqual([]);
  });

  it("a pause (4000) still drops what was awaiting a final", async () => {
    const h = createHarness();
    const first = h.connect();
    const vad = h.vad();
    vad.start();
    h.audio(first.attachment, 10);
    vad.end();
    const stream = h.stt.last();
    h.hub.socketClosed(first.attachment, first.socket, 4000);
    stream.final("said before pausing");
    await settle();
    expect(h.delivered).toEqual([]);
  });
});
