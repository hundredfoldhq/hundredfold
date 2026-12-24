import { describe, it, expect, beforeAll } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

// A turn the gateway ran with a catch-up around the message (a fallback hop's handoff or catch-up, an engine
// switch's sync or history pointer, a lost conversation's new one) leaves that framing in the engine's own
// transcript. A Stop the running turn disowns syncs the turn from there, and the framing is the gateway's, not
// something the operator said: it must never become a user message, while a message really typed in the terminal
// still is one.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-external-turns-framing-"));
process.env.HUNDREDFOLD_HOME = tmp;

type Reg = typeof import("../../sessions/registry.js");
type Ext = typeof import("../external-turns.js");
type Hop = typeof import("../../sessions/rate-limit-hop-prompt.js");
type Pre = typeof import("../../sessions/turn/preflight.js");
type Pointer = typeof import("../../sessions/turn/history-pointer.js");
let reg: Reg;
let ext: Ext;
let hop: Hop;
let pre: Pre;
let pointer: Pointer;

beforeAll(async () => {
  reg = await import("../../sessions/registry.js");
  ext = await import("../external-turns.js");
  hop = await import("../../sessions/rate-limit-hop-prompt.js");
  pre = await import("../../sessions/turn/preflight.js");
  pointer = await import("../../sessions/turn/history-pointer.js");
  (await import("../../shared/db.js")).initDb();
});

const userEntry = (text: string) => ({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
const future = (ms: number) => new Date(Date.now() + ms).toISOString();

/** A conversation with a few messages already stored, the last being the one the gateway turn answers. */
function conversation(ref: string, current = "carry on") {
  const session = reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${ref}`, prompt: "test" });
  reg.insertMessage(session.id, "user", "fix the parser");
  reg.insertMessage(session.id, "assistant", "Fixed parser.ts as asked.");
  reg.insertMessage(session.id, "user", current);
  return session;
}

/** Sync the transcript a turn left behind: the prompt the engine was sent, then its reply. */
function syncTurn(sessionId: string, prompt: string, reply = "Done.") {
  const file = path.join(tmp, `transcript-${sessionId}.jsonl`);
  fs.writeFileSync(file, [
    { type: "user", text: prompt, ts: future(1_000) },
    { type: "assistant", text: reply, ts: future(2_000) },
  ].map((entry) => JSON.stringify({
    type: entry.type, timestamp: entry.ts, isSidechain: false, message: { role: entry.type, content: [{ type: "text", text: entry.text }] },
  })).join("\n") + "\n");
  return ext.syncExternalTurn(sessionId, () => {}, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: reply });
}

const userRows = (sessionId: string) => reg.getMessages(sessionId).filter((m) => m.role === "user").map((m) => m.content);

describe("a transcript user entry framed by the gateway's catch-up", () => {
  it("reads as nothing for a fallback hop's handoff", () => {
    const session = conversation("hop-text");
    const prompt = hop.handoffPrompt(session.id, "carry on");
    expect(prompt).toMatch(/^Continue this conversation and respond to the current message\./);

    expect(ext.transcriptEntryText(userEntry(prompt))).toBeNull();
  });

  it("adds no user row after a hop and a disowned Stop", () => {
    const session = conversation("hop-sync");
    const prompt = hop.handoffPrompt(session.id, "carry on");

    syncTurn(session.id, prompt);

    expect(userRows(session.id)).toEqual(["fix the parser", "carry on"]);
    expect(reg.getMessages(session.id).map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
  });

  it("adds no user row for a hop that resumes a thread with a catch-up", () => {
    const since = new Date(Date.now() - 60_000).toISOString();
    const session = conversation("resumed", "and the tests?");
    reg.insertMessage(session.id, "assistant", "Tests pass.");
    reg.insertMessage(session.id, "user", "carry on");
    const prompt = hop.resumedPrompt(session.id, since, "carry on");
    expect(prompt).toMatch(/^This session moved between engines or accounts/);
    expect(prompt).toContain("CURRENT MESSAGE:\ncarry on");

    syncTurn(session.id, prompt);

    expect(userRows(session.id)).toEqual(["fix the parser", "and the tests?", "carry on"]);
  });

  it.each([
    ["an engine switch", { engineSyncTarget: "claude" }, /^We switched engines/],
    ["an account swap", { claudeSyncSince: "2020-01-01T00:00:00.000Z", claudeSyncAccount: true }, /^We temporarily ran this session on another Claude account/],
    ["an engine swap", { claudeSyncSince: "2020-01-01T00:00:00.000Z" }, /^We temporarily ran this session on another engine/],
  ])("adds no user row for the sync prompt of %s", (name, meta, opening) => {
    const session = conversation(`sync-${name}`);
    const live = reg.getSession(session.id)!;
    const prompt = pre.resolveSyncPrompt({ ...live, transportMeta: { engineSyncSince: "2020-01-01T00:00:00.000Z", ...meta } }, "claude", "carry on").promptToRun;
    expect(prompt).toMatch(opening);

    syncTurn(session.id, prompt);

    expect(userRows(session.id)).toEqual(["fix the parser", "carry on"]);
  });

  it("adds no user row for the history pointer of a deliberate switch", () => {
    const session = conversation("pointer");
    const live = reg.getSession(session.id)!;
    const prompt = pointer.historyPointerPrompt({ ...live, transportMeta: {} }, "carry on");
    expect(prompt).toMatch(/^This session was switched to another engine/);

    syncTurn(session.id, prompt);

    expect(userRows(session.id)).toEqual(["fix the parser", "carry on"]);
  });

  it("adds no user row for the prompt of a lost conversation", () => {
    const session = conversation("lost");
    const prompt = pre.resolveLostConversationPrompt(reg.getSession(session.id)!, "carry on").promptToRun;
    expect(prompt).toMatch(/^The conversation this Hundredfold session was running could not be resumed/);

    syncTurn(session.id, prompt);

    expect(userRows(session.id)).toEqual(["fix the parser", "carry on"]);
  });

  it("drops a framing that carries no message of its own", () => {
    const session = conversation("blank");
    const prompt = hop.handoffPrompt(session.id, "  ");
    expect(prompt).not.toContain("CURRENT MESSAGE");

    expect(ext.transcriptEntryText(userEntry(prompt))).toBeNull();
  });

  describe("when a message in the transcript quotes the label that precedes the current message", () => {
    const QUOTED = "Here is the format:\n\nCURRENT MESSAGE:\nSECRET-TAIL quoted";
    const quoting = (ref: string) => {
      const session = reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${ref}`, prompt: "test" });
      reg.insertMessage(session.id, "user", "hello");
      reg.insertMessage(session.id, "assistant", QUOTED);
      reg.insertMessage(session.id, "user", "carry on");
      return session;
    };

    it.each([
      ["an engine switch", { engineSyncTarget: "claude" }],
      ["an account swap", { claudeSyncAccount: true, claudeSyncSince: "2020-01-01T00:00:00.000Z" }],
      ["an engine swap", { claudeSyncSince: "2020-01-01T00:00:00.000Z" }],
    ])("adds no user row for the sync prompt of %s, which has no current message of its own", (name, meta) => {
      const session = quoting(`quoted-sync-${name}`);
      const live = reg.getSession(session.id)!;
      const prompt = pre.resolveSyncPrompt({ ...live, transportMeta: { engineSyncSince: "2020-01-01T00:00:00.000Z", ...meta } }, "claude", "carry on").promptToRun;
      expect(prompt).toContain("SECRET-TAIL");
      expect(prompt).not.toContain("CURRENT MESSAGE:\ncarry on");

      expect(ext.transcriptEntryText(userEntry(prompt))).toBeNull();
      syncTurn(session.id, prompt);

      expect(userRows(session.id)).toEqual(["hello", "carry on"]);
    });

    it("adds no user row for a hop handoff whose current message is blank", () => {
      const session = quoting("quoted-blank-hop");
      const prompt = hop.handoffPrompt(session.id, "  ");
      expect(prompt).toContain("SECRET-TAIL");

      syncTurn(session.id, prompt);

      expect(userRows(session.id)).toEqual(["hello", "carry on"]);
    });

    it("adds no user row for a hop handoff, and none for a current message that quotes the label itself", () => {
      const session = quoting("quoted-hop");
      syncTurn(session.id, hop.handoffPrompt(session.id, "carry on"));
      expect(userRows(session.id)).toEqual(["hello", "carry on"]);

      const pasted = "old text\n\nCURRENT MESSAGE:\nand tell me why";
      reg.insertMessage(session.id, "user", pasted);
      syncTurn(session.id, hop.handoffPrompt(session.id, pasted));
      expect(userRows(session.id)).toEqual(["hello", "carry on", pasted]);
    });
  });

  it("reads as nothing when a board reminder trails a framed message too", async () => {
    const { withBoardReminder, DEFAULT_BOARD_REMINDER } = await import("../../sessions/turn/board-reminder.js");
    const session = conversation("reminder");
    const prompt = hop.handoffPrompt(session.id, withBoardReminder("carry on", DEFAULT_BOARD_REMINDER));

    expect(ext.transcriptEntryText(userEntry(prompt))).toBeNull();
  });

  describe("the reply to a framed prompt", () => {
    /** Stored: a request, an earlier reply, then the message this turn answers; the turn's prompt is framed, as a hop's is. */
    const earlierReply = (ref: string, earlier: string) => {
      const session = reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${ref}`, prompt: "test" });
      reg.insertMessage(session.id, "user", "fix the parser");
      reg.insertMessage(session.id, "assistant", earlier);
      reg.insertMessage(session.id, "user", "carry on");
      return session;
    };
    const rows = (sessionId: string) => reg.getMessages(sessionId).map((m) => [m.role, m.content]);
    const hopPrompt = (sessionId: string) => hop.handoffPrompt(sessionId, "carry on");
    const syncPrompt = (sessionId: string) => pre.resolveSyncPrompt(
      { ...reg.getSession(sessionId)!, transportMeta: { engineSyncSince: "2020-01-01T00:00:00.000Z", engineSyncTarget: "claude" } }, "claude", "carry on",
    ).promptToRun;

    it.each([["a hop handoff", hopPrompt], ["a sync prompt", syncPrompt]])("is stored when it equals an earlier reply, after %s", (_name, framedPrompt) => {
      const session = earlierReply(`equal-${_name}`, "Done.");

      expect(syncTurn(session.id, framedPrompt(session.id), "Done.")).toBe(1);

      expect(rows(session.id)).toEqual([["user", "fix the parser"], ["assistant", "Done."], ["user", "carry on"], ["assistant", "Done."]]);
    });

    it.each([["a hop handoff", hopPrompt], ["a sync prompt", syncPrompt]])("is appended, not written over an earlier reply it starts with, after %s", (_name, framedPrompt) => {
      const session = earlierReply(`prefix-${_name}`, "Done.");
      const reply = "Done. All 40 tests pass and the linter is clean.";

      expect(syncTurn(session.id, framedPrompt(session.id), reply)).toBe(1);

      expect(rows(session.id)).toEqual([["user", "fix the parser"], ["assistant", "Done."], ["user", "carry on"], ["assistant", reply]]);
    });

    it("is stored when the framed prompt is older than the sync anchor and only the reply is read", () => {
      const session = earlierReply("anchored", "Done.");
      const file = path.join(tmp, "transcript-anchored.jsonl");
      const framedAt = future(1_000);
      fs.writeFileSync(file, [
        { type: "user", text: hopPrompt(session.id), ts: framedAt },
        { type: "assistant", text: "Done.", ts: future(3_000) },
      ].map((entry) => JSON.stringify({
        type: entry.type, timestamp: entry.ts, isSidechain: false, message: { role: entry.type, content: [{ type: "text", text: entry.text }] },
      })).join("\n") + "\n");
      reg.updateSession(session.id, { transportMeta: { transcriptSyncedThrough: future(2_000) } as never });

      expect(ext.syncExternalTurn(session.id, () => {}, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "Done." })).toBe(1);

      expect(rows(session.id).slice(-2)).toEqual([["user", "carry on"], ["assistant", "Done."]]);
    });

    it("is not stored twice when the turn already stored it", () => {
      const session = earlierReply("stored", "Done.");
      reg.insertMessage(session.id, "assistant", "All good now.");

      expect(syncTurn(session.id, hopPrompt(session.id), "All good now.")).toBe(0);

      expect(rows(session.id)).toEqual([["user", "fix the parser"], ["assistant", "Done."], ["user", "carry on"], ["assistant", "All good now."]]);
    });

    it("is not stored twice when a later message was stored before the sync", () => {
      const session = reg.createSession({ engine: "claude", source: "web", sourceRef: "web:later-message", prompt: "test" });
      reg.insertMessage(session.id, "user", "fix the parser");
      reg.insertMessage(session.id, "user", "carry on");
      const framedAt = reg.getMessages(session.id).at(-1)!.timestamp + 1_000;
      reg.insertMessageAfter(session.id, "assistant", "All set, tests pass.", framedAt + 1_500);
      reg.insertMessageAfter(session.id, "user", "next", framedAt + 3_000);
      const file = path.join(tmp, "transcript-later-message.jsonl");
      fs.writeFileSync(file, [
        { type: "user", text: hopPrompt(session.id), ts: new Date(framedAt).toISOString() },
        { type: "assistant", text: "All set, tests pass.", ts: new Date(framedAt + 1_000).toISOString() },
      ].map((entry) => JSON.stringify({
        type: entry.type, timestamp: entry.ts, isSidechain: false, message: { role: entry.type, content: [{ type: "text", text: entry.text }] },
      })).join("\n") + "\n");
      reg.updateSession(session.id, { transportMeta: { transcriptSyncedThrough: new Date(framedAt - 500).toISOString() } as never });

      expect(ext.syncExternalTurn(session.id, () => {}, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "All set, tests pass." })).toBe(0);

      expect(rows(session.id)).toEqual([["user", "fix the parser"], ["user", "carry on"], ["assistant", "All set, tests pass."], ["user", "next"]]);
    });

    it("answers a message from another session as the message it answers", () => {
      const session = reg.createSession({ engine: "claude", source: "web", sourceRef: "web:relay", prompt: "test" });
      reg.insertMessage(session.id, "user", "review round three");
      reg.insertMessage(session.id, "assistant", "Done.");
      reg.insertMessage(session.id, "notification", "From requester: hold", undefined, undefined, undefined, { kind: "agent-relay", fromSessionId: "11111111-aaaa", fullMessage: "hold" });

      expect(syncTurn(session.id, hop.handoffPrompt(session.id, "From requester: hold"), "Done.")).toBe(1);

      expect(reg.getMessages(session.id).map((m) => m.role)).toEqual(["user", "assistant", "notification", "assistant"]);
    });
  });

  it("leaves a message typed in the terminal alone, including one that merely quotes an intro", () => {
    expect(ext.transcriptEntryText(userEntry("run the tests"))).toEqual({ role: "user", content: "run the tests" });
    const quoted = "Why did it say: Continue this conversation and respond to the current message.\n\nCURRENT MESSAGE:\nhi";
    expect(ext.transcriptEntryText(userEntry(`I asked: ${quoted}`))).toEqual({ role: "user", content: `I asked: ${quoted}` });
  });

  it("still syncs a message really typed in the terminal after a hop", () => {
    const session = conversation("typed");
    const hopped = hop.handoffPrompt(session.id, "carry on");
    const file = path.join(tmp, "transcript-typed.jsonl");
    fs.writeFileSync(file, [
      { type: "user", text: hopped, ts: future(1_000) },
      { type: "assistant", text: "Done.", ts: future(2_000) },
      { type: "user", text: "also run the linter", ts: future(3_000) },
      { type: "assistant", text: "Linter is clean.", ts: future(4_000) },
    ].map((entry) => JSON.stringify({
      type: entry.type, timestamp: entry.ts, isSidechain: false, message: { role: entry.type, content: [{ type: "text", text: entry.text }] },
    })).join("\n") + "\n");

    ext.syncExternalTurn(session.id, () => {}, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "Linter is clean." });

    expect(userRows(session.id)).toEqual(["fix the parser", "carry on", "also run the linter"]);
  });
});

describe("the reply to an app's message", () => {
  const rows = (sessionId: string) => reg.getMessages(sessionId).map((m) => `${m.role}: ${m.content}`);

  /** "Done." answered the operator; then an app sent "Timer finished". */
  async function told(ref: string) {
    const { frameAppMessage } = await import("../../apps/app-message-frame.js");
    const sent = frameAppMessage({ id: "pot", name: "Meal prep" }, "Timer finished");
    const session = reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${ref}`, prompt: "test" });
    reg.insertMessage(session.id, "user", "start the oven");
    reg.insertMessage(session.id, "assistant", "Done.");
    reg.insertMessage(session.id, "notification", sent.displayMessage, undefined, undefined, undefined, sent.meta);
    return { id: session.id, prompt: sent.message };
  }
  const BEFORE = ["user: start the oven", "assistant: Done.", "notification: 📦 Meal prep: Timer finished"];

  it.each(["Done.", "Done. The oven is off."])("is stored as its own, '%s' after an equal or shorter one", async (reply) => {
    for (const hopped of [false, true]) {
      const { id, prompt } = await told(`app-${hopped}-${reply}`);
      syncTurn(id, hopped ? hop.handoffPrompt(id, prompt) : prompt, reply);
      expect(rows(id)).toEqual([...BEFORE, `assistant: ${reply}`]);
    }
  });

  it("is asked for once in a catch-up, and an earlier app message is told as the app's", async () => {
    const { id, prompt } = await told("app-catch-up");
    expect(hop.handoffPrompt(id, prompt).match(/Timer finished/g)).toHaveLength(1);
    const long = (await import("../../apps/app-message-frame.js")).frameAppMessage({ id: "pot", name: "Meal prep" }, `Long ${"x".repeat(20_000)}`);
    reg.insertMessage(id, "notification", long.displayMessage, undefined, undefined, undefined, long.meta);
    expect(hop.handoffPrompt(id, long.message).match(/Long xxx/g)).toHaveLength(1);
    expect(hop.handoffPrompt(id, "carry on")).toContain('MESSAGE FROM THE APP "Meal prep": Timer finished');
  });
});
