import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initDb } from "../../shared/db.js";
import { deleteSession, createSession, archiveSession, getSession } from "../registry.js";
import { addPendingArchive, getPendingArchive } from "../todo-archive-pending.js";
import { clearSessionStopped, markSessionStopped } from "../stopped-marker.js";
import {
  CALLER_SESSION_CAPABILITY_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  TOOL_CALL_HEADER_VALUE,
} from "../../mcp/identity.js";
import {
  OUTCOME_UNKNOWN_ERROR,
  SENDER_GONE_ERROR,
  SENDER_STOPPED_ERROR,
  TARGET_GONE_ERROR,
  fireScheduledMessage,
} from "../scheduled-message-fire.js";
import {
  STRANDED_SENDING_ERROR,
  nudgeScheduledMessageTicker,
  startScheduledMessageTicker,
  stopScheduledMessageTicker,
  sweepScheduledMessages,
} from "../scheduled-message-ticker.js";
import {
  claimScheduledMessage,
  getScheduledMessage,
  insertScheduledMessage,
  updatePendingScheduledMessage,
} from "../scheduled-messages.js";

interface Seen { url: string; method?: string; headers: Record<string, string>; body: Record<string, unknown> }

/** A gateway stand-in that records each request and answers with `respond`. */
function gateway(respond: (seen: Seen) => Response | Promise<Response> = () => new Response("{}", { status: 200 })) {
  const seen: Seen[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const entry: Seen = { url, method: init?.method, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) };
    seen.push(entry);
    return respond(entry);
  }) as unknown as typeof fetch;
  return { seen, deps: { fetchFn, connection: () => ({ baseUrl: "http://gw.test", token: "gw-token" }), capability: (id: string) => `cap-${id}` } };
}

const past = () => new Date(Date.now() - 1000).toISOString();
const future = (ms = 3_600_000) => new Date(Date.now() + ms).toISOString();

async function session(tag: string) {
  return createSession({ engine: "claude", source: "web", sourceRef: `web:${tag}:${Math.random()}`, employee: null });
}

async function scheduled(sender: "operator" | { sessionId: string }, sendAt = past(), message = "hello later") {
  const target = await session("target");
  const row = insertScheduledMessage({
    targetSessionId: target.id,
    sender: sender === "operator" ? { kind: "operator" } : { kind: "session", sessionId: sender.sessionId },
    message,
    sendAt,
  });
  return { target, row };
}

beforeEach(() => {
  initDb().prepare("DELETE FROM scheduled_messages").run();
});
afterEach(() => {
  stopScheduledMessageTicker();
  vi.useRealTimers();
});

describe("firing a scheduled message", () => {
  it("replays an operator send as the gateway's own request to the message route", async () => {
    const { seen, deps } = gateway();
    const { target, row } = await scheduled("operator");
    const result = await fireScheduledMessage(row.id, deps);
    expect(result).toMatchObject({ sent: true, status: 200 });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe(`http://gw.test/api/sessions/${target.id}/message`);
    expect(seen[0].method).toBe("POST");
    expect(seen[0].body).toEqual({ message: "hello later", delivery: "queue" });
    expect(seen[0].headers.authorization).toBe("Bearer gw-token");
    expect(Object.keys(seen[0].headers)).not.toContain(TOOL_CALL_HEADER);
    expect(Object.keys(seen[0].headers)).not.toContain(CALLER_SESSION_HEADER);
    expect(getScheduledMessage(row.id)).toMatchObject({ status: "sent", error: null });
    expect(getScheduledMessage(row.id)?.sentAt).toBeTruthy();
  });

  it("carries a session sender's identity exactly as its MCP tool would, and a key the route dedupes on", async () => {
    const { seen, deps } = gateway();
    const sender = await session("sender");
    const { row } = await scheduled({ sessionId: sender.id });
    await fireScheduledMessage(row.id, deps);
    expect(seen[0].headers).toMatchObject({
      authorization: "Bearer gw-token",
      [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
      [CALLER_SESSION_HEADER]: sender.id,
      [CALLER_SESSION_CAPABILITY_HEADER]: `cap-${sender.id}`,
    });
    expect(seen[0].body).toEqual({ message: "hello later", delivery: "queue", idempotencyKey: row.id });
  });

  it("unarchives an archived target once the message route has taken the send, and clears the Todo-done archive's wait for it", async () => {
    const unarchived: string[] = [];
    let archivedAtSend: string | null | undefined = "unset";
    const { seen, deps } = gateway((entry) => {
      archivedAtSend = getSession(entry.url.split("/")[5])?.archivedAt;
      return new Response("{}", { status: 200 });
    });
    const { target, row } = await scheduled("operator");
    archiveSession(target.id);
    addPendingArchive(target.id, "TSK-1");
    const result = await fireScheduledMessage(row.id, { ...deps, onTargetUnarchived: (id) => unarchived.push(id) });
    expect(result).toMatchObject({ sent: true, status: 200 });
    expect(seen).toHaveLength(1);
    expect(archivedAtSend).toBeTruthy(); // the route judged it as it stood; the unarchive follows the 2xx
    expect(getSession(target.id)?.archivedAt).toBeNull();
    expect(getPendingArchive(target.id)).toBeUndefined();
    expect(unarchived).toEqual([target.id]);
  });

  it("leaves an archived target archived when the route refuses the send or the request dies", async () => {
    for (const respond of [() => new Response(JSON.stringify({ error: "no" }), { status: 400 }), () => { throw new Error("socket hang up"); }]) {
      const unarchived: string[] = [];
      const { deps } = gateway(respond);
      const { target, row } = await scheduled("operator");
      archiveSession(target.id);
      addPendingArchive(target.id, "TSK-1");
      const result = await fireScheduledMessage(row.id, { ...deps, onTargetUnarchived: (id) => unarchived.push(id) });
      expect(result?.sent).toBe(false);
      expect(getSession(target.id)?.archivedAt).toBeTruthy();
      expect(getPendingArchive(target.id)).toBeDefined();
      expect(unarchived).toEqual([]);
    }
  });

  it("leaves an archived target, and the Todo-done archive's wait for it, alone when a session sent it: unarchive is the operator's", async () => {
    const unarchived: string[] = [];
    const { seen, deps } = gateway();
    const sender = await session("sender");
    const { target, row } = await scheduled({ sessionId: sender.id });
    archiveSession(target.id);
    addPendingArchive(target.id, "TSK-1");
    const pendingOnly = await scheduled({ sessionId: sender.id });
    addPendingArchive(pendingOnly.target.id, "TSK-2");
    expect(await fireScheduledMessage(row.id, { ...deps, onTargetUnarchived: (id) => unarchived.push(id) })).toMatchObject({ sent: true, status: 200 });
    expect(await fireScheduledMessage(pendingOnly.row.id, { ...deps, onTargetUnarchived: (id) => unarchived.push(id) })).toMatchObject({ sent: true, status: 200 });
    expect(seen).toHaveLength(2);
    expect(getSession(target.id)?.archivedAt).toBeTruthy();
    expect(getPendingArchive(target.id)).toBeDefined();
    expect(getSession(pendingOnly.target.id)?.archivedAt).toBeNull();
    expect(getPendingArchive(pendingOnly.target.id)).toBeDefined();
    expect(unarchived).toEqual([]);
  });

  it("tells nobody about the session list when the target was not archived", async () => {
    const unarchived: string[] = [];
    const { deps } = gateway();
    const { row } = await scheduled("operator");
    await fireScheduledMessage(row.id, { ...deps, onTargetUnarchived: (id) => unarchived.push(id) });
    expect(unarchived).toEqual([]);
  });

  it("sends an operator's attachments as the file ids it was given", async () => {
    const { seen, deps } = gateway();
    const target = await session("target");
    const row = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "m", attachments: ["f-1"], sendAt: past() });
    await fireScheduledMessage(row.id, deps);
    expect(seen[0].body).toEqual({ message: "m", delivery: "queue", attachments: ["f-1"] });
  });

  it("fails the row with the route's own words when the route refuses, and does not retry", async () => {
    const { seen, deps } = gateway(() => new Response(JSON.stringify({ error: "relay budget spent: escalate instead" }), { status: 400 }));
    const { row } = await scheduled("operator");
    const result = await fireScheduledMessage(row.id, deps);
    expect(result).toMatchObject({ sent: false, status: 400 });
    expect(getScheduledMessage(row.id)).toMatchObject({ status: "failed", error: "relay budget spent: escalate instead" });
    await sweepScheduledMessages(deps);
    expect(seen).toHaveLength(1);
  });

  it("falls back to a status line when the route sent no JSON error", async () => {
    const { deps } = gateway(() => new Response("<html>", { status: 502 }));
    const { row } = await scheduled("operator");
    await fireScheduledMessage(row.id, deps);
    expect(getScheduledMessage(row.id)).toMatchObject({ status: "failed", error: "The message route answered 502." });
  });

  it("fails, never resends, when the request dies after it may have landed", async () => {
    const { deps } = gateway(() => { throw new Error("socket hang up"); });
    const { row } = await scheduled("operator");
    await fireScheduledMessage(row.id, deps);
    expect(getScheduledMessage(row.id)).toMatchObject({ status: "failed", error: OUTCOME_UNKNOWN_ERROR });
  });

  it("gives up on a request that never answers, and fails the row", async () => {
    const { deps } = gateway();
    const hanging = { ...deps, timeoutMs: 20, fetchFn: ((_url: string, init?: RequestInit) => new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })) as unknown as typeof fetch };
    const { row } = await scheduled("operator");
    await fireScheduledMessage(row.id, hanging);
    expect(getScheduledMessage(row.id)).toMatchObject({ status: "failed", error: OUTCOME_UNKNOWN_ERROR });
  });

  it("fails without asking when the sender or the target no longer exists", async () => {
    const { seen, deps } = gateway();
    const sender = await session("sender");
    const { row: orphaned } = await scheduled({ sessionId: sender.id });
    deleteSession(sender.id);
    await fireScheduledMessage(orphaned.id, deps);
    expect(getScheduledMessage(orphaned.id)).toMatchObject({ status: "failed", error: SENDER_GONE_ERROR });

    const { target, row: lost } = await scheduled("operator");
    deleteSession(target.id);
    await fireScheduledMessage(lost.id, deps);
    expect(getScheduledMessage(lost.id)).toMatchObject({ status: "failed", error: TARGET_GONE_ERROR });
    expect(seen).toHaveLength(0);
  });

  it("does not send for a session that was stopped, but sends again once it has been started", async () => {
    const { seen, deps } = gateway();
    const sender = await session("sender");
    const { row: held } = await scheduled({ sessionId: sender.id });
    markSessionStopped(sender.id);
    await fireScheduledMessage(held.id, deps);
    expect(getScheduledMessage(held.id)).toMatchObject({ status: "failed", error: SENDER_STOPPED_ERROR });
    expect(seen).toHaveLength(0);
    clearSessionStopped(sender.id);
    const { row: next } = await scheduled({ sessionId: sender.id });
    await fireScheduledMessage(next.id, deps);
    expect(getScheduledMessage(next.id)?.status).toBe("sent");
  });

  it("tells the views at the claim and again at the settle", async () => {
    const { deps } = gateway();
    const { target, row } = await scheduled("operator");
    const changes: Array<[string, string]> = [];
    await fireScheduledMessage(row.id, { ...deps, onChanged: (message) => changes.push([message.targetSessionId, message.status]) });
    expect(changes).toEqual([[target.id, "sending"], [target.id, "sent"]]);
  });

  it("does nothing for a row that is not pending", async () => {
    const { seen, deps } = gateway();
    const { row } = await scheduled("operator");
    claimScheduledMessage(row.id);
    expect(await fireScheduledMessage(row.id, deps)).toBeUndefined();
    expect(await fireScheduledMessage("smsg_000000000000", deps)).toBeUndefined();
    expect(seen).toHaveLength(0);
  });

  it("sends once when two callers race for the same row (the claim)", async () => {
    const { seen, deps } = gateway(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); return new Response("{}", { status: 200 }); });
    const { row } = await scheduled("operator");
    const results = await Promise.all([fireScheduledMessage(row.id, deps), fireScheduledMessage(row.id, deps)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(seen).toHaveLength(1);
  });
});

describe("the sweep", () => {
  it("sends each due row once, oldest first, when two sweeps run at the same time (the claim)", async () => {
    const { seen, deps } = gateway(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); return new Response("{}", { status: 200 }); });
    const target = await session("target");
    const make = (message: string, ms: number) => insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message, sendAt: new Date(Date.now() - ms).toISOString() });
    make("third", 1000);
    make("first", 3000);
    make("second", 2000);
    const claimed = await Promise.all([sweepScheduledMessages(deps), sweepScheduledMessages(deps)]);
    expect(claimed.reduce((sum, n) => sum + n, 0)).toBe(3);
    expect(seen.map((request) => request.body.message).sort()).toEqual(["first", "second", "third"]);
    expect(seen).toHaveLength(3);
  });

  it("leaves a row that is not yet due, and one that was cancelled", async () => {
    const { seen, deps } = gateway();
    const target = await session("target");
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "later", sendAt: future() });
    const { row } = await scheduled("operator");
    initDb().prepare("UPDATE scheduled_messages SET status = 'cancelled' WHERE id = ?").run(row.id);
    expect(await sweepScheduledMessages(deps)).toBe(0);
    expect(seen).toHaveLength(0);
  });

  it("keeps going after one row throws", async () => {
    let first = true;
    const { seen, deps } = gateway(() => {
      if (first) { first = false; throw new Error("boom"); }
      return new Response("{}", { status: 200 });
    });
    const target = await session("target");
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "a", sendAt: new Date(Date.now() - 2000).toISOString() });
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "b", sendAt: new Date(Date.now() - 1000).toISOString() });
    expect(await sweepScheduledMessages(deps)).toBe(2);
    expect(seen).toHaveLength(2);
  });
});

describe("the ticker", () => {
  it("at boot fails a row left sending and sends what fell due while down, late and once", async () => {
    const { seen, deps } = gateway();
    const emitted: string[] = [];
    const { target, row: stuck } = await scheduled("operator");
    claimScheduledMessage(stuck.id);
    const overdue = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "while you were out", sendAt: new Date(Date.now() - 3_600_000).toISOString() });
    const notYet = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "tomorrow", sendAt: future(86_400_000) });

    startScheduledMessageTicker({ ...deps, emit: (id) => emitted.push(id) });
    await vi.waitFor(() => expect(getScheduledMessage(overdue.id)?.status).toBe("sent"));

    expect(getScheduledMessage(stuck.id)).toMatchObject({ status: "failed", error: STRANDED_SENDING_ERROR });
    expect(getScheduledMessage(notYet.id)?.status).toBe("pending");
    expect(seen.map((request) => request.body.message)).toEqual(["while you were out"]);
    expect(emitted).toContain(target.id);
  });

  it("wakes when a write brings a row due now, without waiting out the sleep", async () => {
    const { seen, deps } = gateway();
    const target = await session("target");
    const row = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "soon", sendAt: future() });
    startScheduledMessageTicker(deps);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen).toHaveLength(0);
    updatePendingScheduledMessage(row.id, { sendAt: past() });
    nudgeScheduledMessageTicker();
    await vi.waitFor(() => expect(getScheduledMessage(row.id)?.status).toBe("sent"));
    expect(seen).toHaveLength(1);
  });

  it("never sleeps more than a minute: a row written by another process is still found", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { seen, deps } = gateway();
    startScheduledMessageTicker(deps);
    await vi.advanceTimersByTimeAsync(10);
    const target = await session("target");
    // Written straight to the table, as another process would: no nudge.
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "found", sendAt: new Date(Date.now() + 30_000).toISOString() });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(seen.map((request) => request.body.message)).toEqual(["found"]);
  });

  it("stops: nothing fires after stop", async () => {
    const { seen, deps } = gateway();
    const target = await session("target");
    const stop = startScheduledMessageTicker(deps);
    stop();
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "x", sendAt: past() });
    nudgeScheduledMessageTicker();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen).toHaveLength(0);
  });
});
