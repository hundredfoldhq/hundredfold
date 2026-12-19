import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-chat-live-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: false }));

/**
 * What a member's read of a chat carries of a turn that runs (call C95), and what is kept when the employee is removed while it answers
 * (call C88): the words so far, placed so that `chat:delta` frames join them, and the same words as the chat's last message, marked as cut off.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let cleo: Member;
let registry: typeof import("../../sessions/registry.js");
let stream: typeof import("../../sessions/partial-stream.js");
const kills: string[] = [];
const writers: Array<{ finish(): void }> = [];

beforeAll(async () => {
  const world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-live@example.test", "viewer", "ops", "Cleo");
  registry = await import("../../sessions/registry.js");
  stream = await import("../../sessions/partial-stream.js");
  for (const engine of h.context.sessionManager.getEngines().values()) (engine as { kill: (id: string) => void }).kill = (id: string) => { kills.push(id); };
}, 120_000);
afterAll(async () => {
  for (const writer of writers) writer.finish();
  await h?.close();
});

const mine = (method: string, url: string, body?: unknown) => h.as(cleo, method, url, body);

/** A held chat of one of the member's own employees, made as the gateway makes one. */
async function chatOf(employee: string): Promise<string> {
  const board = (await mine("GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, board, `user:${cleo.userId}`, employee);
  await w.reloadOrg(h);
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: `live:${Math.random()}`, sessionKey: `live:${Math.random()}`, employee, model: "sonnet", people: [`user:${cleo.userId}`],
  } as never).id;
}

/** A turn that runs in the chat, its writer registered as the gateway's is: what is said is persisted and returned as it goes out. */
function turnIn(id: string) {
  registry.updateSession(id, { status: "running", attemptToken: `attempt-${id}` });
  const writer = stream.createPartialStreamWriter(id, `attempt-${id}`);
  writers.push(writer);
  return {
    say: (content: string) => writer.persist({ type: "text", content }),
    call: () => writer.persist({ type: "tool_use", content: "Read", toolName: "Read", toolId: "call-1" }),
    result: () => writer.persist({ type: "tool_result", content: "ok", toolName: "Read", toolId: "call-1" }),
    think: (content: string) => writer.persist({ type: "thinking", content }),
    end: () => writer.finish(),
  };
}

describe("a member's read of a chat while its turn runs", () => {
  it("carries the words so far, placed so that the frames of the same block join them", async () => {
    const id = await chatOf("live-one");
    registry.insertMessage(id, "user", "Plan my day");
    const turn = turnIn(id);
    const first = turn.say("Morning is ");
    turn.say("free, ");
    const last = turn.say("then a call");
    const opened = await mine("GET", `/api/member/chats/${id}`);
    expect(opened.status, opened.text).toBe(200);
    expect(opened.body.liveStream).toEqual({ block: first.streamBlock, text: "Morning is free, then a call" });
    // A frame sent after this read lines up with what it carries: its offset is where the text ends.
    const next = turn.say("!");
    expect(next).toMatchObject({ streamBlock: opened.body.liveStream.block, offset: opened.body.liveStream.text.length });
    expect(last.offset).toBe("Morning is free, ".length);
    // The words so far are not a stored message, and no row of the turn's is in the page.
    expect(opened.body.messages.map((m: { content: string }) => m.content)).toEqual(["Plan my day"]);
    turn.end();
  });

  it("carries the earlier text blocks of the turn, which a tool call closed, before the one being written, and never its thinking or its calls", async () => {
    const id = await chatOf("live-two");
    const turn = turnIn(id);
    turn.think("private reasoning");
    turn.say("First, the morning. ");
    turn.call();
    turn.result();
    turn.say("Then the afternoon. ");
    const second = turn.say("Evening is free.");
    turn.call();
    const third = turn.say("Last thing");
    const opened = await mine("GET", `/api/member/chats/${id}`);
    expect(opened.body.liveStream).toEqual({ block: third.streamBlock, text: "Last thing", before: ["First, the morning. ", "Then the afternoon. Evening is free."] });
    expect(second.streamBlock).toBeLessThan(third.streamBlock as number);
    expect(opened.text).not.toContain("private reasoning");
    expect(opened.text).not.toContain("Using Read");
    expect(opened.body.messages).toEqual([]);
    turn.end();
  });

  it("never carries the model's thinking as the words: not as the head, and not beside the earlier blocks", async () => {
    // A: the turn has only thought so far.
    const first = await chatOf("live-think-a");
    const a = turnIn(first);
    a.think("SECRET-THOUGHT part one");
    const readA = await mine("GET", `/api/member/chats/${first}`);
    expect(readA.text).not.toContain("SECRET-THOUGHT");
    expect(readA.body).not.toHaveProperty("liveStream");
    a.end();
    // B: it said something, called a tool, and is thinking again.
    const second = await chatOf("live-think-b");
    const b = turnIn(second);
    b.say("Visible words. ");
    b.call();
    b.result();
    b.think("SECRET-THOUGHT two");
    const readB = await mine("GET", `/api/member/chats/${second}`);
    expect(readB.text).not.toContain("SECRET-THOUGHT");
    expect(readB.body.liveStream).toMatchObject({ text: "", before: ["Visible words. "] });
    // The words that follow are the answer, in a block of their own.
    const next = b.say("Then the answer");
    expect((await mine("GET", `/api/member/chats/${second}`)).body.liveStream).toEqual({ block: next.streamBlock, text: "Then the answer", before: ["Visible words. "] });
    b.end();
  });

  it("carries the words of a block whose stored row has not been written yet", async () => {
    const id = await chatOf("live-three");
    const turn = turnIn(id);
    turn.say("Not flushed yet");
    expect(registry.getPartialMessages(id)).toEqual([]);
    expect((await mine("GET", `/api/member/chats/${id}`)).body.liveStream.text).toBe("Not flushed yet");
    turn.end();
  });

  it("leaves the head out of an older page, which is not of the turn that runs now", async () => {
    const id = await chatOf("live-older");
    const first = registry.insertMessage(id, "user", "One");
    registry.insertMessage(id, "assistant", "Two");
    turnIn(id).say("Words so far");
    expect((await mine("GET", `/api/member/chats/${id}`)).body.liveStream.text).toBe("Words so far");
    expect((await mine("GET", `/api/member/chats/${id}?before=${first}`)).body).not.toHaveProperty("liveStream");
  });

  it("carries nothing when no turn runs, none has said a word, or the turn is not the one that wrote them", async () => {
    const idle = await chatOf("live-four");
    expect((await mine("GET", `/api/member/chats/${idle}`)).body).not.toHaveProperty("liveStream");
    const silent = await chatOf("live-five");
    turnIn(silent);
    expect((await mine("GET", `/api/member/chats/${silent}`)).body).not.toHaveProperty("liveStream");
    // A writer of an attempt that is over cannot pass its text off as the running turn's.
    const stale = await chatOf("live-six");
    const turn = turnIn(stale);
    turn.say("From a turn that is over");
    registry.updateSession(stale, { attemptToken: "a-newer-attempt" });
    expect((await mine("GET", `/api/member/chats/${stale}`)).body).not.toHaveProperty("liveStream");
    turn.end();
    // Once the turn is over it is a stored message and not a live head.
    registry.updateSession(stale, { status: "idle" });
    expect((await mine("GET", `/api/member/chats/${stale}`)).body).not.toHaveProperty("liveStream");
  });
});

describe("removing an employee while its chat answers", () => {
  it("keeps what was written as the chat's last message, marked as cut off, and the chat is still read", async () => {
    const id = await chatOf("live-seven");
    registry.insertMessage(id, "user", "Plan my day");
    const turn = turnIn(id);
    turn.say("First, the morning. ");
    turn.call();
    turn.result();
    turn.say("Then the after");
    kills.length = 0;
    const removed = await mine("DELETE", "/api/member/employees/live-seven");
    expect(removed.status, removed.text).toBe(200);
    expect(kills).toContain(id);
    // The turn settles after the stop and drops what it had streamed; what was kept is not that.
    registry.deletePartialMessages(id);
    turn.end();
    const opened = await mine("GET", `/api/member/chats/${id}`);
    expect(opened.status, opened.text).toBe(200);
    const messages = opened.body.messages as Array<{ role: string; content: string; cutOff?: true }>;
    expect(messages.map((m) => [m.role, m.content])).toEqual([["user", "Plan my day"], ["assistant", "First, the morning. \n\nThen the after"]]);
    expect(messages[1]).toMatchObject({ cutOff: true });
    expect(messages[0]).not.toHaveProperty("cutOff");
    expect(opened.body.chat).toMatchObject({ closed: true, employeeRemoved: true, stopped: { by: "you", reason: "removed" } });
    expect(opened.body).not.toHaveProperty("liveStream");
  });

  it("keeps the answer and never the thinking when the employee is removed while it thinks", async () => {
    const id = await chatOf("live-think-c");
    const turn = turnIn(id);
    turn.say("Visible words. ");
    turn.call();
    turn.result();
    turn.think("SECRET-THOUGHT three");
    expect((await mine("DELETE", "/api/member/employees/live-think-c")).status).toBe(200);
    registry.deletePartialMessages(id);
    expect(registry.getMessages(id).map((m) => m.content)).toEqual(["Visible words. "]);
    expect(JSON.stringify((await mine("GET", `/api/member/chats/${id}`)).body)).not.toContain("SECRET-THOUGHT");
    turn.end();
    // A turn that has only thought keeps nothing.
    const quiet = await chatOf("live-think-d");
    const thinking = turnIn(quiet);
    thinking.think("SECRET-THOUGHT four");
    expect((await mine("DELETE", "/api/member/employees/live-think-d")).status).toBe(200);
    registry.deletePartialMessages(quiet);
    expect(registry.getMessages(quiet)).toEqual([]);
    thinking.end();
  });

  it("keeps nothing for a chat that is not answering, and no empty message for one that has not written a word", async () => {
    const quiet = await chatOf("live-eight");
    registry.insertMessage(quiet, "assistant", "Said earlier");
    const silent = await chatOf("live-nine");
    turnIn(silent);
    expect((await mine("DELETE", "/api/member/employees/live-eight")).status).toBe(200);
    expect((await mine("DELETE", "/api/member/employees/live-nine")).status).toBe(200);
    expect(registry.getMessages(quiet).map((m) => m.content)).toEqual(["Said earlier"]);
    expect(registry.getMessages(silent)).toEqual([]);
  });

  it("keeps nothing when the member stops the chat itself, as before", async () => {
    const id = await chatOf("live-ten");
    const turn = turnIn(id);
    turn.say("Half a sentence");
    expect((await mine("POST", `/api/member/chats/${id}/stop`, {})).status).toBe(200);
    expect(registry.getMessages(id)).toEqual([]);
    turn.end();
  });

  it("keeps it when the member's account is removed while the chat answers", async () => {
    const dee = await h.join("dee-live@example.test", "viewer", "ops", "Dee");
    const board = (await h.as(dee, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, `user:${dee.userId}`, "live-dee");
    await w.reloadOrg(h);
    const id = registry.createSession({
      engine: "claude", source: "web", sourceRef: `live:${Math.random()}`, sessionKey: `live:${Math.random()}`, employee: "live-dee", model: "sonnet", people: [`user:${dee.userId}`],
    } as never).id;
    const turn = turnIn(id);
    turn.say("Half of the answer");
    const { endMemberChatsOf } = await import("../../gateway/member-chat-ends.js");
    endMemberChatsOf(h.context as never, `user:${dee.userId}`, "removed");
    registry.deletePartialMessages(id);
    expect(registry.getMessages(id).map((m) => [m.role, m.content])).toEqual([["assistant", "Half of the answer"]]);
    turn.end();
  });

  it("is told to other readers of the session as the cut-off answer it is", async () => {
    const id = await chatOf("live-eleven");
    const turn = turnIn(id);
    turn.say("Cut here");
    expect((await mine("DELETE", "/api/member/employees/live-eleven")).status).toBe(200);
    const stored = registry.getMessages(id).filter((m) => m.role === "assistant");
    expect(stored).toHaveLength(1);
    expect(stored[0]?.meta).toMatchObject({ turnOutcome: "cut-off" });
    turn.end();
  });
});
