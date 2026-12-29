import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

// Point the DB at a throwaway dir BEFORE importing the registry (SESSIONS_DB is
// resolved from HUNDREDFOLD_HOME at module load).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-external-turns-"));
process.env.HUNDREDFOLD_HOME = tmp;

type Reg = typeof import("../../sessions/registry.js");
type Ext = typeof import("../external-turns.js");
let reg: Reg;
let ext: Ext;

beforeAll(async () => {
  reg = await import("../../sessions/registry.js");
  ext = await import("../external-turns.js");
  (await import("../../shared/db.js")).initDb();
});

let seq = 0;
function makeSession(overrides: Partial<{ engineSessionId: string }> = {}): string {
  seq += 1;
  const s = reg.createSession({
    engine: "claude",
    source: "web",
    sourceRef: `web:ext-${seq}`,
    prompt: "test",
  });
  if (overrides.engineSessionId) reg.updateSession(s.id, { engineSessionId: overrides.engineSessionId });
  return s.id;
}

/** Write a transcript jsonl of [role, text, isoTs, extra] tuples. */
function writeTranscript(
  entries: Array<{
    type: string;
    text?: string;
    ts: string;
    sidechain?: boolean;
    meta?: boolean;
    toolResult?: boolean;
    promptSource?: string;
    sourceTool?: boolean;
    originKind?: string;
    synthetic?: boolean;
  }>,
): string {
  const file = path.join(tmp, `transcript-${++seq}.jsonl`);
  const lines = entries.map((e) =>
    JSON.stringify({
      type: e.type,
      timestamp: e.ts,
      isSidechain: e.sidechain ?? false,
      ...(e.meta ? { isMeta: true } : {}),
      ...(e.promptSource ? { promptSource: e.promptSource } : {}),
      ...(e.sourceTool ? { sourceToolAssistantUUID: "assistant-tool", toolUseResult: { ok: true } } : {}),
      ...(e.originKind ? { origin: { kind: e.originKind } } : {}),
      message: {
        role: e.type,
        ...(e.synthetic ? { model: "<synthetic>" } : {}),
        content: e.toolResult
          ? [{ type: "tool_result", content: "tool output" }]
          : [{ type: "text", text: e.text ?? "" }],
      },
    }),
  );
  fs.writeFileSync(file, lines.join("\n") + "\n");
  return file;
}

const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

describe("readTranscriptTail", () => {
  it("returns user/assistant text entries newer than the anchor, skipping sidechain/meta/tool-result entries", () => {
    const file = writeTranscript([
      { type: "user", text: "old prompt", ts: iso(60_000) },
      { type: "user", text: "hello", ts: iso(10_000) },
      { type: "assistant", text: "sub-agent text", ts: iso(9_000), sidechain: true },
      { type: "user", ts: iso(8_000), toolResult: true },
      { type: "user", text: "meta entry", ts: iso(7_000), meta: true },
      { type: "assistant", text: "the answer", ts: iso(5_000) },
    ]);
    const tail = ext.readTranscriptTail(file, Date.now() - 30_000);
    expect(tail).not.toBeNull();
    expect(tail!.map((e) => [e.role, e.content])).toEqual([
      ["user", "hello"],
      ["assistant", "the answer"],
    ]);
  });

  it("skips Claude control, compaction, task-notification, and tool-result transcript entries", () => {
    const file = writeTranscript([
      { type: "user", text: "typed prompt", ts: iso(14_000), promptSource: "typed" },
      { type: "user", text: "This session is being continued from a previous conversation that ran out of context.", ts: iso(13_000) },
      { type: "user", text: "<command-name>/compact</command-name>", ts: iso(12_000) },
      { type: "user", text: "<local-command-stdout>Compacted</local-command-stdout>", ts: iso(11_000) },
      { type: "user", text: "<task-notification><result>done</result></task-notification>", ts: iso(10_000), originKind: "task-notification" },
      { type: "user", text: "📩 Agent \"worker\" replied in child session child-1.\n\nTo read the full reply: GET /api/sessions/child-1?last=20", ts: iso(9_500) },
      { type: "user", text: "⚠️ Agent \"worker\" (child session child-1) hit an error and could not finish: failed", ts: iso(9_400) },
      // Banners written before the rename say "Employee"; a session that predates it still holds them.
      { type: "user", text: "📩 Employee \"worker\" replied in child session child-1.\n\nTo read the full reply: GET /api/sessions/child-1?last=20", ts: iso(9_450) },
      { type: "user", text: "⚠️ Employee \"worker\" (child session child-1) hit an error and could not finish: failed", ts: iso(9_350) },
      { type: "user", text: "📩 Thread \"worker\" reported back.\n\nReply preview:\ndone\n\nTo follow up, delegate to this thread via /api/delegations.", ts: iso(9_300) },
      { type: "user", text: "tool result text", ts: iso(9_000), sourceTool: true },
      { type: "user", text: "system continuation", ts: iso(8_000), promptSource: "system" },
      { type: "assistant", text: "No response requested.", ts: iso(7_000), synthetic: true },
      { type: "assistant", text: "real answer", ts: iso(6_000) },
    ]);
    const tail = ext.readTranscriptTail(file, Date.now() - 30_000);
    expect(tail!.map((e) => [e.role, e.content])).toEqual([
      ["user", "typed prompt"],
      ["assistant", "real answer"],
    ]);
  });

  it("returns null (not []) when the file is unreadable", () => {
    expect(ext.readTranscriptTail(path.join(tmp, "nope.jsonl"), 0)).toBeNull();
  });
});

describe("syncExternalTurn", () => {
  let events: Array<{ event: string; payload: unknown }>;
  const emit = (event: string, payload: unknown) => events.push({ event, payload });
  beforeEach(() => { events = []; });

  it("persists the transcript tail in order, advances the anchor, adopts the engine session id, and emits", () => {
    const id = makeSession();
    const file = writeTranscript([
      { type: "user", text: "cli prompt", ts: iso(10_000) },
      { type: "assistant", text: "cli answer", ts: iso(5_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      session_id: "eng-abc",
      transcript_path: file,
      last_assistant_message: "cli answer",
    });
    expect(n).toBe(2);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "cli prompt"],
      ["assistant", "cli answer"],
    ]);
    const session = reg.getSession(id)!;
    expect(session.engineSessionId).toBe("eng-abc");
    expect((session.transportMeta as any)?.[ext.TRANSCRIPT_SYNC_META_KEY]).toBeTruthy();
    expect(events).toEqual([{ event: "session:external-turn", payload: { sessionId: id } }]);
  });

  it("knows a stored message again in the transcript, though the engine was sent it as plain text", () => {
    const id = makeSession();
    const notice = "You were tagged on TSK-1: ask @ann about \\@bob";
    reg.insertMessage(id, "user", notice);
    reg.insertMessage(id, "assistant", "asked \\@bob");
    const file = writeTranscript([
      { type: "user", text: "You were tagged on TSK-1: ask \\@ann about \\\\@bob", ts: iso(10_000) },
      { type: "assistant", text: "asked \\@bob", ts: iso(5_000) },
    ]);
    reg.updateSession(id, { transportMeta: { [ext.TRANSCRIPT_SYNC_META_KEY]: iso(20_000) } as never });

    ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", session_id: "eng-plain", transcript_path: file, last_assistant_message: "asked \\@bob" });

    expect(reg.getMessages(id).map((m) => m.content)).toEqual([notice, "asked \\@bob"]);
  });

  it("knows a typed message again, however many backslashes it has", () => {
    const id = makeSession();
    const typed = "why does \\\\@host fail";
    reg.insertMessage(id, "user", typed);
    reg.insertMessage(id, "assistant", "because");
    const file = writeTranscript([{ type: "user", text: typed, ts: iso(10_000) }, { type: "assistant", text: "because", ts: iso(5_000) }]);
    reg.updateSession(id, { transportMeta: { [ext.TRANSCRIPT_SYNC_META_KEY]: iso(20_000) } as never });

    ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", session_id: "eng-typed", transcript_path: file, last_assistant_message: "because" });

    expect(reg.getMessages(id).map((m) => m.content)).toEqual([typed, "because"]);
  });

  it("writes down who sent each message it adds, once, and nothing for rows it only reconciles", async () => {
    const db = (await import("../../shared/db.js")).initDb();
    const kindsOf = (sessionId: string) => (db.prepare("SELECT kind FROM message_events WHERE session_id = ? ORDER BY id").all(sessionId) as Array<{ kind: string }>).map((row) => row.kind);
    const typed = makeSession();
    const file = writeTranscript([
      { type: "user", text: "typed in the terminal", ts: iso(10_000) },
      { type: "assistant", text: "answered there", ts: iso(5_000) },
    ]);
    const stop = { hook_event_name: "Stop", session_id: "cli-kinds", transcript_path: file };
    expect(ext.syncExternalTurn(typed, emit, stop)).toBe(2);
    expect(ext.syncExternalTurn(typed, emit, stop)).toBe(0);
    expect(kindsOf(typed)).toEqual(["operatorToAgent", "agentToOperator"]);

    // The hook's own text, when there is no transcript to read: in a session that reports to another, its answer.
    const child = makeSession();
    db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(typed, child);
    expect(ext.syncExternalTurn(child, emit, { hook_event_name: "Stop", session_id: "gone", transcript_path: "/nope.jsonl", last_assistant_message: "late report" })).toBe(1);
    expect(kindsOf(child)).toEqual(["agentToAgent"]);

    const gatewayTurn = makeSession();
    reg.insertMessage(gatewayTurn, "user", "sent from the chat");
    reg.insertMessage(gatewayTurn, "assistant", "the answer");
    const same = writeTranscript([
      { type: "user", text: "sent from the chat", ts: iso(-1_000) },
      { type: "assistant", text: "the answer, in full", ts: iso(-2_000) },
    ]);
    expect(ext.syncExternalTurn(gatewayTurn, emit, { hook_event_name: "Stop", session_id: "cli-same", transcript_path: same })).toBe(0);
    expect(kindsOf(gatewayTurn)).toEqual([]);
  });

  it("collapses a usage-limit retry storm — N identical adjacent user turns become one row, anchor still advances to the newest entry", () => {
    const id = makeSession();
    const now = Date.now();
    const at = (msAgo: number) => new Date(now - msAgo).toISOString();
    // The wait-and-retry loop re-sends the SAME prompt on every probe while the
    // limit never clears: the transcript accumulates identical user turns with
    // no assistant turn between them (the newest is the most recent probe).
    const file = writeTranscript([
      { type: "user", text: "BOUNDED review prompt", ts: at(50_000) },
      { type: "user", text: "BOUNDED review prompt", ts: at(40_000) },
      { type: "user", text: "BOUNDED review prompt", ts: at(30_000) },
      { type: "user", text: "BOUNDED review prompt", ts: at(20_000) },
      { type: "user", text: "BOUNDED review prompt", ts: at(10_000) },
    ]);
    const newest = at(10_000);
    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      session_id: "eng-storm",
      transcript_path: file,
      last_assistant_message: "",
    });
    // One row, not five.
    expect(n).toBe(1);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "BOUNDED review prompt"],
    ]);
    // Anchor advanced to the NEWEST transcript entry (not the kept copy's older
    // timestamp) so the dropped duplicates are never re-read on the next sync.
    expect((reg.getSession(id)!.transportMeta as any)?.[ext.TRANSCRIPT_SYNC_META_KEY]).toBe(newest);
    // Re-running the same Stop inserts nothing.
    expect(ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      session_id: "eng-storm",
      transcript_path: file,
      last_assistant_message: "",
    })).toBe(0);
    expect(reg.getMessages(id)).toHaveLength(1);
  });

  it("keeps distinct adjacent turns and a legitimately repeated question separated by a reply", () => {
    const id = makeSession();
    const file = writeTranscript([
      { type: "user", text: "what time is it?", ts: iso(40_000) },
      { type: "assistant", text: "3pm", ts: iso(35_000) },
      { type: "user", text: "what time is it?", ts: iso(30_000) },
      { type: "assistant", text: "3:01pm", ts: iso(25_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      session_id: "eng-repeat",
      transcript_path: file,
      last_assistant_message: "3:01pm",
    });
    // The repeat is NOT collapsed — an assistant turn sits between the two.
    expect(n).toBe(4);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "what time is it?"],
      ["assistant", "3pm"],
      ["user", "what time is it?"],
      ["assistant", "3:01pm"],
    ]);
  });

  it("does not persist an unclaimed Claude transcript tail after the logical session switches engines", () => {
    const id = makeSession({ engineSessionId: "claude-old" });
    reg.switchSessionTarget(id, {
      engine: "codex",
      model: "gpt-5.5",
      effortLevel: "medium",
    });
    const file = writeTranscript([
      { type: "user", text: "old claude prompt", ts: iso(10_000) },
      { type: "assistant", text: "old claude answer", ts: iso(5_000) },
    ]);

    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      session_id: "claude-old",
      transcript_path: file,
      last_assistant_message: "old claude answer",
    });

    expect(n).toBe(0);
    expect(reg.getSession(id)?.engine).toBe("codex");
    expect(reg.getMessages(id)).toEqual([]);
    expect(events).toEqual([]);
  });

  it("is idempotent — a repeated Stop for the same turn inserts nothing (anchor dedup)", () => {
    const id = makeSession();
    const file = writeTranscript([
      { type: "user", text: "once", ts: iso(10_000) },
      { type: "assistant", text: "only once", ts: iso(5_000) },
    ]);
    const payload = { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "only once" };
    expect(ext.syncExternalTurn(id, emit, payload)).toBe(2);
    expect(ext.syncExternalTurn(id, emit, payload)).toBe(0);
    expect(ext.syncExternalTurn(id, emit, payload)).toBe(0);
    expect(reg.getMessages(id)).toHaveLength(2);
    expect(events).toHaveLength(1); // emitted only for the real insert
  });

  it("a later turn appended to the same transcript syncs incrementally", () => {
    const id = makeSession();
    const file = writeTranscript([
      { type: "user", text: "turn one", ts: iso(20_000) },
      { type: "assistant", text: "answer one", ts: iso(15_000) },
    ]);
    const payload = { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "answer one" };
    expect(ext.syncExternalTurn(id, emit, payload)).toBe(2);

    fs.appendFileSync(file, [
      JSON.stringify({ type: "user", timestamp: iso(8_000), isSidechain: false, message: { role: "user", content: [{ type: "text", text: "turn two" }] } }),
      JSON.stringify({ type: "assistant", timestamp: iso(4_000), isSidechain: false, message: { role: "assistant", content: [{ type: "text", text: "answer two" }] } }),
    ].join("\n") + "\n");
    expect(ext.syncExternalTurn(id, emit, payload)).toBe(2);
    expect(reg.getMessages(id).map((m) => m.content)).toEqual(["turn one", "answer one", "turn two", "answer two"]);
  });

  it("without an anchor, entries older than the newest DB message are never re-inserted", () => {
    const id = makeSession();
    // A gateway-run turn already persisted its messages (DB insert time = now).
    reg.insertMessage(id, "user", "gateway prompt");
    reg.insertMessage(id, "assistant", "gateway answer");
    // The transcript holds that same (older) turn plus nothing new.
    const file = writeTranscript([
      { type: "user", text: "gateway prompt", ts: iso(10_000) },
      { type: "assistant", text: "gateway answer", ts: iso(5_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "gateway answer" });
    expect(n).toBe(0);
    expect(reg.getMessages(id)).toHaveLength(2);
  });

  it("skips a session whose run() is in flight (status running)", () => {
    const id = makeSession();
    reg.updateSession(id, { status: "running" });
    const file = writeTranscript([{ type: "assistant", text: "mid-turn", ts: iso(1_000) }]);
    expect(ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "mid-turn" })).toBe(0);
    expect(reg.getMessages(id)).toHaveLength(0);
  });

  it("syncs a terminal-typed turn the running gateway turn has disowned", () => {
    const id = makeSession();
    // A previous gateway turn left the transcript synced through its end.
    const earlier = [
      { type: "user", text: "earlier prompt", ts: iso(20_000) },
      { type: "assistant", text: "earlier answer", ts: iso(19_000) },
    ];
    reg.insertMessage(id, "user", "earlier prompt");
    reg.insertMessage(id, "assistant", "earlier answer");
    ext.markTranscriptSyncedThrough(id, undefined, writeTranscript(earlier));
    // The operator types a turn into the terminal; while it runs, a composer
    // message is sent (persisted at once) and its gateway turn waits.
    reg.insertMessage(id, "user", "composer message");
    reg.updateSession(id, { status: "running" });
    const file = writeTranscript([
      ...earlier,
      { type: "user", text: "operator question", ts: iso(3_000) },
      { type: "assistant", text: "operator answer", ts: iso(500) },
    ]);
    const stop = { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "operator answer" };
    expect(ext.syncExternalTurn(id, emit, stop, { foreignToRunningTurn: true })).toBe(2);
    expect(reg.getMessages(id).map((m) => `${m.role}: ${m.content}`)).toEqual([
      "user: earlier prompt",
      "assistant: earlier answer",
      "user: composer message",
      "user: operator question",
      "assistant: operator answer",
    ]);
    // Idempotent: the same disowned Stop again inserts nothing.
    expect(ext.syncExternalTurn(id, emit, stop, { foreignToRunningTurn: true })).toBe(0);
  });

  it("the registry's unclaimed-Stop consumer passes the running turn's disowning through (live bug 2)", async () => {
    const { HookRegistry } = await import("../hook-registry.js");
    const registry = new HookRegistry(30_000, 60_000, 2_000);
    registry.setUnclaimedHookHandler(ext.createUnclaimedStopSync(emit));
    const run = (label: string) => {
      const id = makeSession();
      const earlier = [
        { type: "user", text: `${label} earlier`, ts: iso(20_000) },
        { type: "assistant", text: `${label} earlier answer`, ts: iso(19_000) },
      ];
      reg.insertMessage(id, "user", `${label} earlier`);
      reg.insertMessage(id, "assistant", `${label} earlier answer`);
      ext.markTranscriptSyncedThrough(id, undefined, writeTranscript(earlier));
      reg.updateSession(id, { status: "running" });
      const file = writeTranscript([
        ...earlier,
        { type: "user", text: "operator question", ts: iso(3_000) },
        { type: "assistant", text: "operator answer", ts: iso(500) },
      ]);
      return { id, stop: { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "operator answer" } };
    };
    // Disowned by the running turn (the path claude-interactive takes): synced now.
    const disowned = run("disowned");
    registry.consumeAsUnclaimed(disowned.id, disowned.stop);
    expect(reg.getMessages(disowned.id).map((m) => m.content)).toEqual(
      ["disowned earlier", "disowned earlier answer", "operator question", "operator answer"],
    );
    // An ordinary unclaimed Stop on a running session is still left to the run.
    const ordinary = run("ordinary");
    registry.deliver(ordinary.id, ordinary.stop);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect(reg.getMessages(ordinary.id)).toHaveLength(2);
    registry.dispose();
  });

  it("a Stop the running turn disowned is synced despite the run", () => {
    const id = makeSession();
    reg.updateSession(id, { status: "running" });
    const file = writeTranscript([
      { type: "user", text: "<task-notification>\n<task-id>b1</task-id>\n</task-notification>", ts: iso(3_000), originKind: "task-notification" },
      { type: "assistant", text: "background answer", ts: iso(1_000) },
    ]);
    const payload = { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "background answer" };
    expect(ext.syncExternalTurn(id, emit, payload, { foreignToRunningTurn: true })).toBe(1);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([["assistant", "background answer"]]);
    // Redelivered: already persisted, nothing new.
    expect(ext.syncExternalTurn(id, emit, payload, { foreignToRunningTurn: true })).toBe(0);
    expect(reg.getMessages(id)).toHaveLength(1);
  });

  it("a disowned Stop whose final entry is not flushed yet is persisted from the hook text, once", () => {
    // Claude Code writes the transcript lazily: at Stop time the tail can still
    // lack the turn's last assistant entry.
    const id = makeSession();
    reg.updateSession(id, { status: "running" });
    const file = writeTranscript([
      { type: "user", text: "<task-notification>\n<task-id>b1</task-id>\n</task-notification>", ts: iso(3_000), originKind: "task-notification" },
    ]);
    const payload = { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "background answer" };
    expect(ext.syncExternalTurn(id, emit, payload, { foreignToRunningTurn: true })).toBe(1);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([["assistant", "background answer"]]);
    // The entry lands afterwards, timestamped before the sync: behind the anchor.
    fs.appendFileSync(file, JSON.stringify({
      type: "assistant", timestamp: iso(2_000), isSidechain: false,
      message: { role: "assistant", content: [{ type: "text", text: "background answer" }] },
    }) + "\n");
    reg.updateSession(id, { status: "idle" });
    expect(ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "background answer" })).toBe(0);
    expect(reg.getMessages(id)).toHaveLength(1);
  });

  it("falls back to the hook payload text when the transcript is unreadable — once", () => {
    const id = makeSession({ engineSessionId: "no-such-claude-session" });
    const payload = {
      hook_event_name: "Stop",
      transcript_path: path.join(tmp, "missing.jsonl"),
      last_assistant_message: "answer from hook",
    };
    expect(ext.syncExternalTurn(id, emit, payload)).toBe(1);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([["assistant", "answer from hook"]]);
    // Redelivered Stop with the same text → deduped against the newest message.
    expect(ext.syncExternalTurn(id, emit, payload)).toBe(0);
    expect(reg.getMessages(id)).toHaveLength(1);
  });

  it("reconciles an already-persisted turn in place — newer continuation entries upgrade a truncated assistant row instead of duplicating (cutoff + dup fix)", () => {
    const id = makeSession();
    // run() completion already persisted this turn: user prompt + an assistant
    // row TRUNCATED at an early Stop (DB insert time = now).
    reg.insertMessage(id, "user", "hire token maxer");
    reg.insertMessage(id, "assistant", "On it.");
    // The Claude harness then wrote continuation entries for the SAME turn with
    // timestamps NEWER than the persist (so they slip past the timestamp anchor),
    // and the assistant text is now complete (a superset of the truncated row).
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([
      { type: "user", text: "hire token maxer", ts: future(1_000) },
      { type: "assistant", text: "On it. Token Maxer hired — operations, reporting to chief-of-staff.", ts: future(2_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      transcript_path: file,
      last_assistant_message: "On it. Token Maxer hired — operations, reporting to chief-of-staff.",
    });
    // No duplicate rows inserted...
    expect(n).toBe(0);
    const msgs = reg.getMessages(id);
    expect(msgs).toHaveLength(2);
    // ...and the truncated assistant row was upgraded to the complete text.
    expect(msgs.map((m) => [m.role, m.content])).toEqual([
      ["user", "hire token maxer"],
      ["assistant", "On it. Token Maxer hired — operations, reporting to chief-of-staff."],
    ]);
    // Still emits so the chat view refetches the de-truncated content.
    expect(events).toEqual([{ event: "session:external-turn", payload: { sessionId: id } }]);
  });

  it("does not insert a persisted turn again because a thinking row sits inside it", () => {
    const id = makeSession();
    reg.insertMessage(id, "user", "think about it");
    reg.insertMessage(id, "thinking", "weighing the options");
    reg.insertMessage(id, "assistant", "Done.");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    // The tail repeats the persisted turn and adds one new prompt: only the new one is inserted.
    const file = writeTranscript([
      { type: "user", text: "think about it", ts: future(1_000) },
      { type: "assistant", text: "Done.", ts: future(2_000) },
      { type: "user", text: "and now this", ts: future(3_000) },
    ]);
    ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "Done." });
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "think about it"],
      ["thinking", "weighing the options"],
      ["assistant", "Done."],
      ["user", "and now this"],
    ]);
  });

  it("keeps the board reminder the gateway appended out of a reconciled user row", async () => {
    const { withBoardReminder, DEFAULT_BOARD_REMINDER } = await import("../../sessions/turn/board-reminder.js");
    const id = makeSession();
    reg.insertMessage(id, "user", "please look at the Todo");
    reg.insertMessage(id, "assistant", "On it.");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([
      { type: "user", text: withBoardReminder("please look at the Todo", DEFAULT_BOARD_REMINDER), ts: future(1_000) },
      { type: "assistant", text: "On it. Done.", ts: future(2_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "On it. Done." });
    expect(n).toBe(0);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "please look at the Todo"],
      ["assistant", "On it. Done."],
    ]);
  });

  it("reads a user transcript entry without the board reminder, and an entry that was only the reminder as nothing", async () => {
    const { withBoardReminder, DEFAULT_BOARD_REMINDER } = await import("../../sessions/turn/board-reminder.js");
    const entry = (text: string) => ({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
    expect(ext.transcriptEntryText(entry(withBoardReminder("line one\n\nline two", DEFAULT_BOARD_REMINDER))))
      .toEqual({ role: "user", content: "line one\n\nline two" });
    expect(ext.transcriptEntryText(entry(withBoardReminder("", DEFAULT_BOARD_REMINDER)))).toBeNull();
  });

  it("keeps the platform context refresh of a resumed turn out of the user row a stopped turn leaves in the transcript", async () => {
    const { buildPlatformContextRefresh, buildPromptWithPlatformContext } = await import("../../engines/platform-context.js");
    const { plainPrompt } = await import("../../shared/plain-prompt.js");
    const { withBoardReminder, DEFAULT_BOARD_REMINDER } = await import("../../sessions/turn/board-reminder.js");
    const refresh = buildPlatformContextRefresh({
      schemaVersion: 1, gatewayBootId: "boot", hundredfoldSessionId: "sess-1", source: "web", channel: "web:chat", thread: "",
      user: "web-user", workingDirectory: "/work", gatewayBaseUrl: "http://127.0.0.1:8123", selectedEngine: "claude",
      resolvedModel: "sonnet", resolvedEffort: "high", configuredDefaultEngine: "claude", configuredModels: { claude: "sonnet" }, logLevel: "info",
    });
    // What the engine is handed on a resumed session (claude-interactive's spawnPrompt), and so what its transcript holds when the turn is stopped.
    const sent = plainPrompt(
      buildPromptWithPlatformContext({
        prompt: withBoardReminder("please look at the Todo", DEFAULT_BOARD_REMINDER),
        resumeSessionId: "engine-1",
        platformContextRefresh: refresh,
      }),
      "please look at the Todo",
    );
    expect(sent).toContain("Hundredfold platform context refresh");
    const entry = { type: "user", message: { role: "user", content: [{ type: "text", text: sent }] } };
    expect(ext.transcriptEntryText(entry)).toEqual({ role: "user", content: "please look at the Todo" });

    const id = makeSession();
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([{ type: "user", text: sent, ts: future(1_000) }]);
    ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", transcript_path: file });
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([["user", "please look at the Todo"]]);
  });

  it("keeps the interrupted-message wrapper and the platform context refresh out of a stopped turn's rows, and reconciles with the rows already stored", async () => {
    const { buildPlatformContextRefresh, buildPromptWithPlatformContext } = await import("../../engines/platform-context.js");
    const { plainPrompt } = await import("../../shared/plain-prompt.js");
    const { withInterruptedPrompts } = await import("../../shared/interrupted-prompts.js");
    const { withBoardReminder, DEFAULT_BOARD_REMINDER } = await import("../../sessions/turn/board-reminder.js");
    const refresh = buildPlatformContextRefresh({
      schemaVersion: 1, gatewayBootId: "boot", hundredfoldSessionId: "sess-1", source: "web", channel: "web:chat", thread: "",
      user: "web-user", workingDirectory: "/work", gatewayBaseUrl: "http://127.0.0.1:8123", selectedEngine: "claude",
      resolvedModel: "sonnet", resolvedEffort: "high", configuredDefaultEngine: "claude", configuredModels: { claude: "sonnet" }, logLevel: "info",
    });
    // The turn that interrupted another one: the unread message leads, the refresh is owed, the reminder follows.
    const sent = plainPrompt(
      buildPromptWithPlatformContext({
        prompt: withBoardReminder(withInterruptedPrompts("queued third", ["typed second"]), DEFAULT_BOARD_REMINDER),
        resumeSessionId: "engine-1",
        platformContextRefresh: refresh,
      }),
      "queued third",
    );
    expect(sent).toContain("EARLIER MESSAGE:");
    expect(ext.transcriptEntryText({ type: "user", message: { role: "user", content: [{ type: "text", text: sent }] } }))
      .toEqual({ role: "user", content: "queued third" });

    const id = makeSession();
    reg.insertMessage(id, "user", "typed second");
    reg.insertMessage(id, "user", "queued third");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([
      { type: "user", text: "typed second", ts: future(1_000) },
      { type: "user", text: sent, ts: future(2_000) },
    ]);
    ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", transcript_path: file });
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([["user", "typed second"], ["user", "queued third"]]);
  });

  it("shows a stored user row that holds the interrupted-message wrapper and the refresh as what was typed", async () => {
    const { buildPlatformContextRefresh } = await import("../../engines/platform-context.js");
    const { withInterruptedPrompts } = await import("../../shared/interrupted-prompts.js");
    const refresh = buildPlatformContextRefresh({
      schemaVersion: 1, gatewayBootId: "boot", hundredfoldSessionId: "sess-1", source: "web", channel: "web:chat", thread: "",
      user: "web-user", workingDirectory: "/work", gatewayBaseUrl: "http://127.0.0.1:8123", selectedEngine: "claude",
      resolvedModel: "sonnet", resolvedEffort: "high", configuredDefaultEngine: "claude", configuredModels: { claude: "sonnet" }, logLevel: "info",
    });
    const id = makeSession();
    reg.insertMessage(id, "user", `${refresh}\n\n${withInterruptedPrompts("queued third", ["typed second"])}`);
    reg.insertMessage(id, "user", withInterruptedPrompts("queued fourth", ["typed second"]));
    expect(reg.getMessages(id).map((m) => m.content)).toEqual(["queued third", "queued fourth"]);
  });

  it("shows a user message stored with the platform context refresh as what was typed", async () => {
    const { buildPlatformContextRefresh } = await import("../../engines/platform-context.js");
    const refresh = buildPlatformContextRefresh({
      schemaVersion: 1, gatewayBootId: "boot", hundredfoldSessionId: "sess-1", source: "web", channel: "web:chat", thread: "",
      user: "web-user", workingDirectory: "/work", gatewayBaseUrl: "http://127.0.0.1:8123", selectedEngine: "claude",
      resolvedModel: "sonnet", resolvedEffort: "high", configuredDefaultEngine: "claude", configuredModels: { claude: "sonnet" }, logLevel: "info",
    });
    const id = makeSession();
    reg.insertMessage(id, "user", `${refresh}\n\nwhat is the status?`);
    reg.insertMessage(id, "assistant", "Quoting: Hundredfold platform context refresh");
    const rows = reg.getMessages(id).map((m) => [m.role, m.content]);
    expect(rows).toEqual([["user", "what is the status?"], ["assistant", "Quoting: Hundredfold platform context refresh"]]);
    expect(reg.getMessagePage(id, { limit: 10 }).messages.map((m) => m.content)).toEqual(["what is the status?", "Quoting: Hundredfold platform context refresh"]);
  });

  it("keeps the pause notice, with the board reminder after it, out of a reconciled user row", async () => {
    const { withBoardReminder, DEFAULT_BOARD_REMINDER } = await import("../../sessions/turn/board-reminder.js");
    const { withPauseNotice } = await import("../../sessions/pause-notice.js");
    const notice = "[Gateway notice] While this session was paused (compaction), TST-1 moved executing → blocked (by reconciler). If that is wrong, correct it with update_work_item; otherwise carry on.";
    const id = makeSession();
    reg.insertMessage(id, "user", "please look at the Todo");
    reg.insertMessage(id, "assistant", "On it.");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([
      { type: "user", text: withBoardReminder(withPauseNotice("please look at the Todo", notice), DEFAULT_BOARD_REMINDER), ts: future(1_000) },
      { type: "assistant", text: "On it. Done.", ts: future(2_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "On it. Done." });
    expect(n).toBe(0);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "please look at the Todo"],
      ["assistant", "On it. Done."],
    ]);
  });

  it("does not import an internal child callback prompt as a user message", () => {
    const id = makeSession();
    reg.insertMessage(id, "notification", "📩 worker replied in child session child-1");
    reg.insertMessage(id, "assistant", "I read the child reply and here is the summary.");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([
      { type: "user", text: "📩 Agent \"worker\" replied in child session child-1.\n\nTo read the full reply: GET /api/sessions/child-1?last=20", ts: future(1_000) },
      { type: "assistant", text: "I read the child reply and here is the summary.", ts: future(2_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      transcript_path: file,
      last_assistant_message: "I read the child reply and here is the summary.",
    });
    expect(n).toBe(0);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["notification", "📩 worker replied in child session child-1"],
      ["assistant", "I read the child reply and here is the summary."],
    ]);
  });

  it("reconciles already-persisted gateway turns even when a notification sits between the user and assistant rows", () => {
    const id = makeSession();
    reg.insertMessage(id, "user", "gateway prompt");
    reg.insertMessage(id, "notification", "background status");
    reg.insertMessage(id, "assistant", "gateway answer");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([
      { type: "user", text: "gateway prompt", ts: future(1_000) },
      { type: "assistant", text: "gateway answer", ts: future(2_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      transcript_path: file,
      last_assistant_message: "gateway answer",
    });
    expect(n).toBe(0);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "gateway prompt"],
      ["notification", "background status"],
      ["assistant", "gateway answer"],
    ]);
  });

  it("can mark a gateway-owned Claude transcript as synced through its latest timestamp", () => {
    const engineSessionId = `eng-${++seq}`;
    const id = makeSession({ engineSessionId });
    const file = path.join(tmp, `${engineSessionId}.jsonl`);
    const latest = iso(1_000);
    fs.writeFileSync(file, [
      JSON.stringify({ type: "user", timestamp: iso(2_000), message: { role: "user", content: [{ type: "text", text: "prompt" }] } }),
      JSON.stringify({ type: "assistant", timestamp: latest, message: { role: "assistant", content: [{ type: "text", text: "answer" }] } }),
    ].join("\n") + "\n");
    ext.markTranscriptSyncedThrough(id, engineSessionId, file);
    expect((reg.getSession(id)!.transportMeta as any)?.[ext.TRANSCRIPT_SYNC_META_KEY]).toBe(latest);
  });

  it("does not count a gateway-owned sync as terminal activity, since a failed turn syncs too", () => {
    const engineSessionId = `eng-${++seq}`;
    const id = makeSession({ engineSessionId });
    const file = path.join(tmp, `${engineSessionId}.jsonl`);
    const stamp = iso(1_000);
    fs.writeFileSync(file, JSON.stringify({
      type: "assistant", timestamp: stamp, isApiErrorMessage: true,
      message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "Login expired · Please run /login" }] },
    }) + "\n");
    ext.markTranscriptSyncedThrough(id, engineSessionId, file);
    const meta = reg.getSession(id)!.transportMeta as any;
    expect(meta[ext.TRANSCRIPT_SYNC_META_KEY]).toBe(stamp);
    expect(meta[ext.TRANSCRIPT_ACTIVITY_META_KEY]).toBeUndefined();
  });

  it("counts a turn typed into the terminal as terminal activity", () => {
    const id = makeSession();
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const newestIso = future(2_000);
    const file = writeTranscript([
      { type: "user", text: "typed prompt", ts: future(1_000) },
      { type: "assistant", text: "typed answer", ts: newestIso },
    ]);
    expect(ext.syncExternalTurn(id, emit, { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "typed answer" })).toBe(2);
    expect((reg.getSession(id)!.transportMeta as any)[ext.TRANSCRIPT_ACTIVITY_META_KEY]).toBe(newestIso);
  });

  it("does not mistake a genuinely new CLI turn for an already-persisted one (different content → normal insert)", () => {
    const id = makeSession();
    reg.insertMessage(id, "user", "first prompt");
    reg.insertMessage(id, "assistant", "first answer");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([
      { type: "user", text: "second prompt", ts: future(1_000) },
      { type: "assistant", text: "second answer", ts: future(2_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      transcript_path: file,
      last_assistant_message: "second answer",
    });
    expect(n).toBe(2);
    expect(reg.getMessages(id).map((m) => m.content)).toEqual([
      "first prompt", "first answer", "second prompt", "second answer",
    ]);
  });

  it("inserts only the new message when the tail carries an already-persisted one ahead of it (partial overlap)", () => {
    const id = makeSession();
    // run() persisted this turn, but the anchor landed older than its own
    // assistant entry — so the tail re-reads that entry AND the next turn's.
    reg.insertMessage(id, "user", "ship the autopilot");
    reg.insertMessage(id, "assistant", "Autopilot engaged.");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const newestIso = future(2_000);
    const file = writeTranscript([
      { type: "assistant", text: "Autopilot engaged.", ts: future(1_000) },
      { type: "assistant", text: "Autopilot's first move done.", ts: newestIso },
    ]);
    const payload = {
      hook_event_name: "Stop",
      transcript_path: file,
      last_assistant_message: "Autopilot's first move done.",
    };
    expect(ext.syncExternalTurn(id, emit, payload)).toBe(1);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "ship the autopilot"],
      ["assistant", "Autopilot engaged."],
      ["assistant", "Autopilot's first move done."],
    ]);
    // Anchor advanced past the new entry, so an immediate repeat is a no-op.
    expect((reg.getSession(id)!.transportMeta as any)?.[ext.TRANSCRIPT_SYNC_META_KEY]).toBe(newestIso);
    expect(ext.syncExternalTurn(id, emit, payload)).toBe(0);
    expect(reg.getMessages(id)).toHaveLength(3);
  });

  it("upgrades a truncated row on the partial-overlap path and appends only the new message", () => {
    const id = makeSession();
    reg.insertMessage(id, "user", "hire a reviewer");
    reg.insertMessage(id, "assistant", "On it.");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([
      { type: "assistant", text: "On it. Reviewer hired.", ts: future(1_000) },
      { type: "assistant", text: "Reviewer is on the first queue item.", ts: future(2_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      transcript_path: file,
      last_assistant_message: "Reviewer is on the first queue item.",
    });
    expect(n).toBe(1);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "hire a reviewer"],
      ["assistant", "On it. Reviewer hired."],
      ["assistant", "Reviewer is on the first queue item."],
    ]);
  });

  it("does not swallow a repeated prompt that matches mid-history — the new turn inserts both messages", () => {
    const id = makeSession();
    reg.insertMessage(id, "user", "continue");
    reg.insertMessage(id, "assistant", "old answer");
    const future = (ms: number) => new Date(Date.now() + ms).toISOString();
    const file = writeTranscript([
      { type: "user", text: "continue", ts: future(1_000) },
      { type: "assistant", text: "new answer", ts: future(2_000) },
    ]);
    const n = ext.syncExternalTurn(id, emit, {
      hook_event_name: "Stop",
      transcript_path: file,
      last_assistant_message: "new answer",
    });
    expect(n).toBe(2);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "continue"],
      ["assistant", "old answer"],
      ["user", "continue"],
      ["assistant", "new answer"],
    ]);
  });
});

describe("an app's message in a transcript", () => {
  it("is never read back as something the operator typed", async () => {
    const { frameAppMessage } = await import("../../apps/app-message-frame.js");
    const { message } = frameAppMessage({ id: "pot", name: 'Meal\n"prep"' }, "Timer finished");
    expect(message.split("\n")[0]).toBe('📦 Message from the app "Meal prep" (pot) (sent by the app, not typed by the operator):');
    expect(ext.transcriptEntryText({ type: "user", message: { role: "user", content: message } })).toBeNull();
  });

  it.each([
    ["the platform context refresh", "## Hundredfold platform context refresh\nThe context below is current.\n\n## Current session\n- Session ID: s\n## Current configuration\n- Gateway: g\n\n"],
    ["the left-background note", "[Gateway] A background task this session started is still running.\nCheck its outcome directly.\n\n"],
  ])("is not read back from behind %s either", async (_label, wrapper) => {
    const { frameAppMessage } = await import("../../apps/app-message-frame.js");
    const sent = `${wrapper}${frameAppMessage({ id: "pot", name: "pot" }, "Timer finished").message}`;
    expect(ext.transcriptEntryText({ type: "user", message: { role: "user", content: sent } })).toBeNull();
    // The wrapper is one that is taken off: the operator's words behind it are read as theirs.
    expect(ext.transcriptEntryText({ type: "user", message: { role: "user", content: `${wrapper}hello` } })).toEqual({ role: "user", content: "hello" });
  });
});

describe("syncExternalTurn — waking the parent", () => {
  // The production shape: a delegated child whose gateway turn settled (settle
  // callback sent), whose PTY then kept producing Stops because Claude Code
  // re-invoked the model each time a background subagent finished. Those Stops
  // are unclaimed and land here. The session ran on a remote build host, so the
  // gateway cannot read its transcript — the hook-payload fallback is the path
  // that lost senior-developer-qa's final report on 2026-09-13.
  let events: Array<{ event: string; payload: unknown }>;
  const emit = (event: string, payload: unknown) => events.push({ event, payload });
  const originalFetch = globalThis.fetch;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    events = [];
    fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  /** A settled child of `parent` with a live attempt token, as settleTurn leaves it. */
  function makeSettledChild(parentId: string, employee = "senior-developer-qa"): string {
    const child = reg.createSession({
      engine: "claude",
      source: "web",
      sourceRef: `web:child-${++seq}`,
      prompt: "review this",
      parentSessionId: parentId,
      employee,
    });
    reg.beginSessionAttempt(child.id);
    const token = reg.getSession(child.id)!.attemptToken!;
    reg.completeSessionAttempt(child.id, token, { status: "idle", attemptOutcome: "succeeded" });
    return child.id;
  }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

  it("wakes the parent from the hook-payload fallback path, once per distinct reply", async () => {
    const parentId = makeSession();
    const childId = makeSettledChild(parentId);
    const stop = (text: string) => ({
      hook_event_name: "Stop",
      transcript_path: path.join(tmp, "on-the-remote-host.jsonl"),
      last_assistant_message: text,
    });

    expect(ext.syncExternalTurn(childId, emit, stop("Adversarial reviewer still running; I'll merge and report when it lands."))).toBe(1);
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Redelivered Stop: nothing persisted, nobody woken.
    expect(ext.syncExternalTurn(childId, emit, stop("Adversarial reviewer still running; I'll merge and report when it lands."))).toBe(0);
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // The final report.
    expect(ext.syncExternalTurn(childId, emit, stop("# Changes required\n\nP1 …"))).toBe(1);
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const calls = fetchSpy.mock.calls.map(([url, opts]) => ({ url, body: JSON.parse(opts.body) }));
    expect(calls.every((c) => c.url.endsWith(`/api/sessions/${parentId}/message`))).toBe(true);
    expect(calls.every((c) => c.body.role === "notification")).toBe(true);
    expect(calls[0].body.message).toContain("Adversarial reviewer still running");
    expect(calls[1].body.message).toContain("# Changes required");
    expect(calls[1].body.displayMessage).toMatch(/^📩 senior-developer-qa replied\n/);
    expect(calls[1].body.meta).toMatchObject({ kind: "child-reply", employee: "senior-developer-qa", childSessionId: childId });

    // Each wake has its own durable receipt, distinct from the settle callback's identity.
    const deliveries = reg.listPendingSessionDeliveries().concat(
      calls.map((c) => reg.getSessionDelivery(c.body.callbackDeliveryId)!),
    );
    const attempts = new Set(deliveries.map((d) => d.sourceAttempt));
    expect(attempts.size).toBe(2);
    const token = reg.getSession(childId)!.attemptToken!;
    for (const attempt of attempts) expect(attempt.startsWith(`${token}:external:`)).toBe(true);
    expect(deliveries.every((d) => d.deliveryKind === "parent-external-turn")).toBe(true);
  });

  it("wakes the parent from the transcript path with the newest assistant entry, and not for reconciled gateway turns", async () => {
    const parentId = makeSession();
    const childId = makeSettledChild(parentId);
    reg.updateSession(childId, { engineSessionId: "eng-child" });
    // What run() persisted at settle.
    reg.insertMessage(childId, "user", "review this");
    reg.insertMessage(childId, "assistant", "Own findings are drafted; persona reviewers still running.");
    const settledAt = Date.now();

    // The continuation: Claude Code's task notification (control text — skipped)
    // and the model's reply.
    const file = writeTranscript([
      { type: "user", text: "review this", ts: new Date(settledAt - 60_000).toISOString() },
      { type: "assistant", text: "Own findings are drafted; persona reviewers still running.", ts: new Date(settledAt - 50_000).toISOString() },
      { type: "user", text: "<task-notification>agent done</task-notification>", ts: new Date(settledAt + 1_000).toISOString(), originKind: "task-notification" },
      { type: "assistant", text: "Merged. Verdict: pass.", ts: new Date(settledAt + 2_000).toISOString() },
    ]);
    const n = ext.syncExternalTurn(childId, emit, { hook_event_name: "Stop", session_id: "eng-child", transcript_path: file, last_assistant_message: "Merged. Verdict: pass." });
    expect(n).toBe(1);
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body).message).toContain("Merged. Verdict: pass.");

    // Same Stop again: anchor dedup, no second wake.
    expect(ext.syncExternalTurn(childId, emit, { hook_event_name: "Stop", session_id: "eng-child", transcript_path: file, last_assistant_message: "Merged. Verdict: pass." })).toBe(0);
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does not wake anyone for a session without a parent, nor when the agent has alwaysNotify: false", async () => {
    const orphan = makeSession({ engineSessionId: "no-such-claude-session" });
    expect(ext.syncExternalTurn(orphan, emit, { hook_event_name: "Stop", transcript_path: path.join(tmp, "missing.jsonl"), last_assistant_message: "typed in the terminal" })).toBe(1);

    const parentId = makeSession();
    const quiet = makeSettledChild(parentId, "quiet-worker");
    expect(ext.syncExternalTurn(quiet, emit, { hook_event_name: "Stop", transcript_path: path.join(tmp, "missing.jsonl"), last_assistant_message: "quiet reply" }, {
      resolveEmployee: (slug) => (slug === "quiet-worker" ? { id: slug, name: slug, alwaysNotify: false } as any : undefined),
    })).toBe(1);

    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(reg.getMessages(orphan)).toHaveLength(1);
    expect(reg.getMessages(quiet)).toHaveLength(1);
  });

  it("wakes the parent once across three background-wait replies and the final report", async () => {
    const store = await import("../../work-items/store.js");
    const { runtimeActivity } = await import("../../sessions/background-work.js");
    const parentId = makeSession();
    const childId = makeSettledChild(parentId);
    const todo = store.createWorkItem({ title: "long build", status: "executing" });
    (await import("../../shared/db.js")).initDb().prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo.id, childId);
    const stop = (text: string) => ({ hook_event_name: "Stop", transcript_path: path.join(tmp, "missing.jsonl"), last_assistant_message: text });

    runtimeActivity.set(childId, { activeStreams: 0, activeMonitors: 1, lastActivityAt: Date.now() });
    for (const text of ["Build started; waiting on it.", "Build passed; test run started, waiting.", "Tests running; still waiting."]) {
      expect(ext.syncExternalTurn(childId, emit, stop(text))).toBe(1);
    }
    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    // The newest held reply is parked with the session, count and all.
    expect((reg.getSession(childId)!.transportMeta as any).interimRelayHold).toMatchObject({ count: 3, text: "Tests running; still waiting." });
    expect(reg.listHeldInterimReplySessionIds()).toContain(childId);

    runtimeActivity.delete(childId);
    expect(ext.syncExternalTurn(childId, emit, stop("All checks pass; PR is ready."))).toBe(1);
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body).message).toContain("All checks pass; PR is ready.");
    expect((reg.getSession(childId)!.transportMeta as any)?.interimRelayHold).toBeUndefined();
    expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);
  });

  it("relays a held reply once the child's Todo leaves execution, though its task still runs", async () => {
    const store = await import("../../work-items/store.js");
    const { transition, setTodoStatusChangeListener } = await import("../../work-items/transitions.js");
    const { runtimeActivity } = await import("../../sessions/background-work.js");
    const { HELD_REPLY_SETTLE_MS, reviewHeldInterimRepliesOnTodoStatusChange } = await import("../../sessions/held-replies.js");
    const parentId = makeSession();
    const childId = makeSettledChild(parentId);
    const todo = store.createWorkItem({ title: "serve the preview", status: "executing" });
    (await import("../../shared/db.js")).initDb().prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo.id, childId);
    const stop = (text: string) => ({ hook_event_name: "Stop", transcript_path: path.join(tmp, "missing.jsonl"), last_assistant_message: text });
    setTodoStatusChangeListener(reviewHeldInterimRepliesOnTodoStatusChange);
    try {
      runtimeActivity.set(childId, { activeStreams: 0, activeMonitors: 1, lastActivityAt: Date.now() });
      expect(ext.syncExternalTurn(childId, emit, stop("Preview is up and still running in the background."))).toBe(1);
      await flush();
      expect(fetchSpy).not.toHaveBeenCalled();

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      transition(todo.id, "in_review", "test");
      await vi.advanceTimersByTimeAsync(HELD_REPLY_SETTLE_MS);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchSpy.mock.calls[0][1].body).message).toContain("Preview is up and still running in the background.");
      expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);
    } finally {
      vi.useRealTimers();
      setTodoStatusChangeListener(null);
      runtimeActivity.delete(childId);
    }
  });

  it("relays a turn that answers the parent's own message at once, and drops the held wait", async () => {
    const store = await import("../../work-items/store.js");
    const { runtimeActivity } = await import("../../sessions/background-work.js");
    const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
    const parentId = makeSession();
    const childId = makeSettledChild(parentId);
    const todo = store.createWorkItem({ title: "long build", status: "executing" });
    (await import("../../shared/db.js")).initDb().prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo.id, childId);
    const stop = (text: string) => ({ hook_event_name: "Stop", transcript_path: path.join(tmp, "missing.jsonl"), last_assistant_message: text });
    const relayFrom = (fromSessionId: string) => ({ kind: "agent-relay", fromSessionId, fromLabel: "Lead", hops: 1, maxHops: 12, fullMessage: "status?" });
    const answer = async (text: string) => {
      reg.insertMessage(childId, "assistant", text);
      await notifyParentSessionAndWait(reg.getSession(childId)!, { result: text });
    };
    runtimeActivity.set(childId, { activeStreams: 0, activeMonitors: 1, lastActivityAt: Date.now() });
    try {
      expect(ext.syncExternalTurn(childId, emit, stop("Build started; waiting on it."))).toBe(1);
      await flush();
      expect(reg.listHeldInterimReplySessionIds()).toContain(childId);

      // A message from someone else is not the parent asking: that turn's reply waits too.
      reg.insertMessage(childId, "notification", "status?", undefined, undefined, undefined, relayFrom("someone-else"));
      await answer("Build is at step 2 of 5.");
      expect(fetchSpy).not.toHaveBeenCalled();

      reg.insertMessage(childId, "notification", "status?", undefined, undefined, undefined, relayFrom(parentId));
      await answer("Build is at step 3 of 5, about 10 min left.");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchSpy.mock.calls[0][1].body).message).toContain("Build is at step 3 of 5, about 10 min left.");
      expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);

      // The parent's message is answered; the next wait is held again.
      expect(ext.syncExternalTurn(childId, emit, stop("Tests running; still waiting."))).toBe(1);
      await flush();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      runtimeActivity.delete(childId);
    }
  });

  describe("a child that orchestrates children of its own", () => {
    // A reply an earlier test left held would be judged (and relayed) by the status-change review.
    beforeEach(async () => {
      (await import("../../sessions/held-replies.js")).__resetHeldRepliesForTest();
    });

    /** A child Todo `executing`, with an orchestrating child session and two open child Todos of its own. */
    async function orchestrator() {
      const store = await import("../../work-items/store.js");
      const parentId = makeSession();
      const childId = makeSettledChild(parentId);
      const todo = store.createWorkItem({ title: "multi-stream job", status: "executing" });
      (await import("../../shared/db.js")).initDb().prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo.id, childId);
      const open = [1, 2].map((n) => store.createWorkItem({ title: `stream ${n}`, status: "executing", parentId: todo.id }));
      const turnEnd = async (text: string) => {
        const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
        reg.insertMessage(childId, "assistant", text);
        await notifyParentSessionAndWait(reg.getSession(childId)!, { result: text });
      };
      return { parentId, childId, todo, open, turnEnd };
    }

    /** Move every open child Todo of `todoId` out of execution, so the child has none open. */
    async function settleChildTodos(todoId: string) {
      const { initDb } = await import("../../shared/db.js");
      initDb().prepare("UPDATE work_items SET status = 'done' WHERE parent_id = ?").run(todoId);
    }

    it("holds the turn ends that follow its children's callbacks; its milestone report is the one wake", async () => {
      const { childId, turnEnd } = await orchestrator();
      for (const text of ["Stream 1 settled a QA round; still waiting on stream 2.", "No change; waiting on both streams.", "Stream 2 is running its tests; nothing to do yet."]) {
        await turnEnd(text);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      expect((reg.getSession(childId)!.transportMeta as any).interimRelayHold).toMatchObject({ count: 3 });

      // The milestone goes to the parent with send_to_session (that call is the wake); the turn end that follows adds none.
      reg.recordChildReportedToParent(childId, reg.getSession(childId)!.attemptToken!);
      await turnEnd("Milestone sent to the lead.");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);
    });

    it("still relays a question or blocker at once", async () => {
      const { childId, turnEnd } = await orchestrator();
      await turnEnd("Still waiting on stream 2.");
      expect(fetchSpy).not.toHaveBeenCalled();

      await turnEnd("I am blocked: which repository should stream 2 use?");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchSpy.mock.calls[0][1].body).message).toContain("which repository should stream 2 use");
      expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);
    });

    it("still relays an answer to the parent's own message at once", async () => {
      const { parentId, childId, turnEnd } = await orchestrator();
      await turnEnd("Still waiting on stream 2.");
      expect(fetchSpy).not.toHaveBeenCalled();

      reg.insertMessage(childId, "notification", "status?", undefined, undefined, undefined, { kind: "agent-relay", fromSessionId: parentId, fromLabel: "Lead", hops: 1, maxHops: 12, fullMessage: "status?" });
      await turnEnd("Stream 1 is done, stream 2 is half way.");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchSpy.mock.calls[0][1].body).message).toContain("Stream 1 is done, stream 2 is half way.");
      expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);
    });

    it("relays an error at once, and drops the held wait", async () => {
      const { childId, turnEnd } = await orchestrator();
      const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
      await turnEnd("Still waiting on stream 2.");
      expect(reg.listHeldInterimReplySessionIds()).toContain(childId);
      await notifyParentSessionAndWait(reg.getSession(childId)!, { error: "engine crashed" });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);
    });

    it("relays the held reply once its last open child settles, and not before", async () => {
      const { childId, open, turnEnd } = await orchestrator();
      const { transition, setTodoStatusChangeListener } = await import("../../work-items/transitions.js");
      const { HELD_REPLY_SETTLE_MS, reviewHeldInterimRepliesOnTodoStatusChange } = await import("../../sessions/held-replies.js");
      setTodoStatusChangeListener(reviewHeldInterimRepliesOnTodoStatusChange);
      try {
        await turnEnd("Both streams are running; waiting.");
        expect(reg.listHeldInterimReplySessionIds()).toContain(childId);

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        transition(open[0].id, "in_review", "test");
        await vi.advanceTimersByTimeAsync(HELD_REPLY_SETTLE_MS);
        expect(fetchSpy).not.toHaveBeenCalled();

        transition(open[1].id, "in_review", "test");
        await vi.advanceTimersByTimeAsync(HELD_REPLY_SETTLE_MS);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body).message).toContain("Both streams are running; waiting.");
        expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);
      } finally {
        vi.useRealTimers();
        setTodoStatusChangeListener(null);
      }
    });

    it("relays the held reply when its last open child is parked in backlog, where nothing will start it", async () => {
      const { childId, open, turnEnd } = await orchestrator();
      const { transition, setTodoStatusChangeListener } = await import("../../work-items/transitions.js");
      const { HELD_REPLY_SETTLE_MS, reviewHeldInterimRepliesOnTodoStatusChange } = await import("../../sessions/held-replies.js");
      const store = await import("../../work-items/store.js");
      setTodoStatusChangeListener(reviewHeldInterimRepliesOnTodoStatusChange);
      try {
        await turnEnd("Both streams are running; waiting.");
        transition(open[0].id, "in_review", "test");
        // Assigned to the operator, a backlog Todo is one the board walk never starts: not open.
        const { OPERATOR_ASSIGNEE } = await import("../../work-items/operator-assignee.js");
        (await import("../../shared/db.js")).initDb().prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(OPERATOR_ASSIGNEE, open[1].id);

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        transition(open[1].id, "backlog", "test");
        expect(store.getWorkItem(open[1].id)?.status).toBe("backlog");
        await vi.advanceTimersByTimeAsync(HELD_REPLY_SETTLE_MS);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);
      } finally {
        vi.useRealTimers();
        setTodoStatusChangeListener(null);
      }
    });

    it("counts a delegated session still in flight, and relays once the child has none open", async () => {
      const { childId, todo, turnEnd } = await orchestrator();
      await settleChildTodos(todo.id);
      const delegate = reg.createSession({ engine: "claude", source: "web", sourceRef: `web:delegate-${++seq}`, prompt: "go", parentSessionId: childId });
      reg.updateSession(delegate.id, { status: "running" });
      await turnEnd("Waiting on the delegated session.");
      expect(fetchSpy).not.toHaveBeenCalled();

      reg.updateSession(delegate.id, { status: "idle" });
      await turnEnd("The delegated session is done; all work is complete.");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("relays a reply of a child that has no open children, as before", async () => {
      const { childId, todo, turnEnd } = await orchestrator();
      await settleChildTodos(todo.id);
      await turnEnd("Nothing left open; here is the summary.");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(reg.listHeldInterimReplySessionIds()).not.toContain(childId);
    });
  });

  it("an explicit send_to_session relay suppresses exactly one later wake", async () => {
    const parentId = makeSession();
    const childId = makeSettledChild(parentId);
    const token = reg.getSession(childId)!.attemptToken!;
    reg.recordChildReportedToParent(childId, token);
    const stop = (text: string) => ({ hook_event_name: "Stop", transcript_path: path.join(tmp, "missing.jsonl"), last_assistant_message: text });

    expect(ext.syncExternalTurn(childId, emit, stop("Findings sent to senior-developer."))).toBe(1);
    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((reg.getSession(childId)!.transportMeta as any)?.reportedToParentAttempt).toBeUndefined();

    expect(ext.syncExternalTurn(childId, emit, stop("Post-pass commit verified; pass stands."))).toBe(1);
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("transcripts of a session on another Claude profile", () => {
  let events: Array<{ event: string; payload: unknown }>;
  const emit = (event: string, payload: unknown) => events.push({ event, payload });
  let profileDir: string;
  let ownDir: string;
  let orgRegistryMod: typeof import("../org-registry.js");

  beforeEach(async () => {
    events = [];
    profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-profile-"));
    ownDir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-own-profile-"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", ownDir);
    fs.mkdirSync(path.join(tmp, "org", "dept"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "org", "dept", "profile-employee.yaml"),
      `name: profile-employee\npersona: test persona\nclaudeConfigDir: ${profileDir}\n`,
    );
    orgRegistryMod = await import("../org-registry.js");
    orgRegistryMod.resetOrgRegistryForTests();
    orgRegistryMod.refreshOrg();
  });
  afterEach(() => {
    orgRegistryMod.resetOrgRegistryForTests();
    vi.unstubAllEnvs();
    fs.rmSync(path.join(tmp, "org"), { recursive: true, force: true });
  });

  /** A session of the profile employee, with its transcript only under the profile. */
  function makeProfileSession(): { id: string; engineSessionId: string; assistantIso: string } {
    const engineSessionId = `eng-profile-${++seq}`;
    const s = reg.createSession({
      engine: "claude",
      source: "web",
      sourceRef: `web:profile-${seq}`,
      prompt: "test",
      employee: "profile-employee",
    });
    reg.updateSession(s.id, { engineSessionId });
    const assistantIso = iso(1_000);
    const projectDir = path.join(profileDir, "projects", "-some-project");
    fs.mkdirSync(projectDir, { recursive: true });
    const line = (type: string, text: string, ts: string) =>
      JSON.stringify({ type, timestamp: ts, message: { role: type, content: [{ type: "text", text }] } });
    fs.writeFileSync(
      path.join(projectDir, `${engineSessionId}.jsonl`),
      [line("user", "typed in the terminal", iso(2_000)), line("assistant", "answered in the terminal", assistantIso)].join("\n") + "\n",
    );
    return { id: s.id, engineSessionId, assistantIso };
  }

  it("markTranscriptSyncedThrough anchors on the transcript under the session's profile", () => {
    const { id, assistantIso } = makeProfileSession();
    ext.markTranscriptSyncedThrough(id);
    expect((reg.getSession(id)!.transportMeta as any)?.[ext.TRANSCRIPT_SYNC_META_KEY]).toBe(assistantIso);
  });

  it("syncExternalTurn reads the transcript under the session's profile when the hook names none", () => {
    const { id } = makeProfileSession();
    const n = ext.syncExternalTurn(id, emit, { hook_event_name: "Stop" });
    expect(n).toBe(2);
    expect(reg.getMessages(id).map((m) => [m.role, m.content])).toEqual([
      ["user", "typed in the terminal"],
      ["assistant", "answered in the terminal"],
    ]);
  });

  it("scheduleOnLoadTailSync finds the transcript under the session's profile", async () => {
    const { id } = makeProfileSession();
    ext.scheduleOnLoadTailSync(id, emit);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reg.getMessages(id).map((m) => m.content)).toEqual(["typed in the terminal", "answered in the terminal"]);
    expect(events).toEqual([{ event: "session:external-turn", payload: { sessionId: id } }]);
  });
});
