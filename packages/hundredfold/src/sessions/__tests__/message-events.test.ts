import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestHome } from "./helpers/turn-parity-harness.js";

/** The ledger of message kinds and problems: what each helper decides, and what the database writes down by itself. */

createTestHome("hundredfold-message-events-");
let registry: typeof import("../registry.js");
let events: typeof import("../message-events.js");
let queue: typeof import("../queue-item-registry.js");
let scheduled: typeof import("../scheduled-messages.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;

beforeAll(async () => {
  registry = await import("../registry.js");
  events = await import("../message-events.js");
  queue = await import("../queue-item-registry.js");
  scheduled = await import("../scheduled-messages.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);

beforeEach(() => { db.exec("DELETE FROM message_events; DELETE FROM queue_items; DELETE FROM scheduled_messages"); });

const rows = () => db.prepare("SELECT session_id AS sessionId, kind FROM message_events ORDER BY id").all();
const session = (extra: Record<string, unknown> = {}) => registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, ...extra }).id;

describe("incomingKindOf", () => {
  it("calls a user row the operator's unless its writer says otherwise", () => {
    expect(events.incomingKindOf("user", undefined, undefined)).toBe("operatorToAgent");
    expect(events.incomingKindOf("user", undefined, "operator")).toBe("operatorToAgent");
    expect(events.incomingKindOf("user", undefined, "agent")).toBe("agentToAgent");
    expect(events.incomingKindOf("user", undefined, "system")).toBe("systemToAgent");
  });

  it("calls a notification another session's words when it relays one, the gateway's own otherwise, and a child's report nothing", () => {
    expect(events.incomingKindOf("notification", { kind: "agent-relay" }, "operator")).toBe("agentToAgent");
    for (const kind of ["child-reply", "child-error"]) expect(events.incomingKindOf("notification", { kind }, "operator")).toBeUndefined();
    for (const meta of [undefined, {}, { kind: "manager-visibility" }, { kind: 7 }]) expect(events.incomingKindOf("notification", meta as never, undefined)).toBe("systemToAgent");
  });
});

describe("recordMessageEvent", () => {
  it("writes the kind, the session and the time, and nothing else", () => {
    const id = session();
    events.recordMessageEvent(id, "agentToOperator", 1234);
    expect(db.prepare("SELECT at_ms AS at, session_id AS sessionId, kind FROM message_events").all()).toEqual([{ at: 1234, sessionId: id, kind: "agentToOperator" }]);
    expect(db.prepare("PRAGMA table_info(message_events)").all().map((column) => (column as { name: string }).name)).toEqual(["id", "at_ms", "session_id", "kind"]);
  });

  it("ignores a kind it does not know, and never throws when it cannot write", () => {
    const id = session();
    events.recordMessageEvent(id, "gossip" as never);
    events.recordMessageEvent(id, undefined);
    expect(rows()).toEqual([]);
    const closed = new (db.constructor as new (path: string) => typeof db)(":memory:");
    closed.close();
    expect(() => events.recordMessageEvent(id, "turnError", 1, closed)).not.toThrow();
  });
});

describe("when recording began", () => {
  it("is written once, into an empty ledger, under no session", () => {
    const began = () => db.prepare("SELECT at_ms AS at, session_id AS sessionId FROM message_events WHERE kind = 'recordingStarted'").all() as Array<{ at: number; sessionId: string }>;
    const before = Date.now();
    events.migrateMessageEvents(db);
    const [mark, ...others] = began();
    expect(others).toEqual([]);
    expect(mark!.sessionId).toBe("");
    expect(Math.abs(mark!.at - before)).toBeLessThan(10_000);
    events.migrateMessageEvents(db);
    expect(began()).toEqual([mark]);
    // A ledger that already holds events keeps its first one as the beginning.
    db.exec("DELETE FROM message_events");
    events.recordMessageEvent(session(), "turnError");
    events.migrateMessageEvents(db);
    expect(began()).toEqual([]);
  });
});

describe("recordReply", () => {
  it("is to the operator for a session nobody waits on, and to a session for one that reports to another", () => {
    const parent = session();
    const lone = session();
    const child = session({ parentSessionId: parent });
    events.recordReply(lone);
    events.recordReply(child);
    expect(rows()).toEqual([{ sessionId: lone, kind: "agentToOperator" }, { sessionId: child, kind: "agentToAgent" }]);
  });

  it("writes nothing for a session that is gone", () => {
    events.recordReply("gone");
    expect(rows()).toEqual([]);
  });
});

describe("what the database writes down by itself", () => {
  it("counts a queued message cancelled before it ran, however it was cancelled, and none that ran", () => {
    const id = session();
    const cancelled = queue.enqueueQueueItem(id, `key-${id}`, "one");
    const withdrawn = queue.enqueueQueueItem(id, `key-${id}`, "two");
    const ran = queue.enqueueQueueItem(id, `key-${id}`, "three");
    queue.cancelQueueItem(cancelled);
    queue.withdrawPendingQueueItem(withdrawn);
    queue.markQueueItemRunning(ran);
    queue.markQueueItemCompleted(ran);
    queue.cancelQueueItem(ran); // already completed: not cancelled, so not counted
    expect(rows()).toEqual([{ sessionId: id, kind: "notDelivered" }, { sessionId: id, kind: "notDelivered" }]);
    const at = db.prepare("SELECT at_ms AS at FROM message_events").all() as Array<{ at: number }>;
    for (const { at: ms } of at) expect(Math.abs(Date.now() - ms)).toBeLessThan(10_000);
  });

  it("does not count rows folded into another by a send-now, which that row's turn delivers", async () => {
    const merge = await import("../queue-merge.js");
    const id = session();
    const dispatch = { attachments: [], speechDerived: false };
    const [one, two, three] = ["a", "b", "c"].map((text) => queue.enqueueQueueItem(id, `key-${id}`, text, { dispatch }));
    expect(merge.mergePendingQueueItems(`key-${id}`, three!)).toEqual([one, two]);
    expect(rows()).toEqual([]);
    expect(db.prepare("SELECT status FROM queue_items WHERE id IN (?, ?)").all(one, two)).toEqual([{ status: "cancelled" }, { status: "cancelled" }]);
    // A parked message the operator withdraws is still not delivered.
    const withdrawn = queue.enqueueQueueItem(id, `key-${id}`, "d", { dispatch });
    queue.cancelQueueItem(withdrawn);
    expect(rows()).toEqual([{ sessionId: id, kind: "notDelivered" }]);
  });

  it("does not count lateral sends folded into the survivor", async () => {
    const supersede = await import("../queued-send-supersede.js");
    const { lateralSendDedupeKey } = await import("../incoming-turn.js");
    const from = session();
    const to = session();
    const key = `key-${to}`;
    const make = (text: string) => {
      const itemId = queue.enqueueQueueItem(to, key, text);
      db.prepare("UPDATE queue_items SET dedupe_key = ? WHERE id = ?").run(lateralSendDedupeKey(from, to, text), itemId);
      return itemId;
    };
    const [first, , last] = [make("one"), make("two"), make("three")];
    expect(supersede.foldParkedLateralSends(key, last!)).toHaveLength(2);
    expect(first).toBeTruthy();
    expect(rows()).toEqual([]);
  });

  it("counts a scheduled message that fails, once", () => {
    const id = session();
    const made = scheduled.insertScheduledMessage({ targetSessionId: id, sender: { kind: "operator" }, message: "later", sendAt: new Date(Date.now() + 3_600_000).toISOString() });
    scheduled.claimScheduledMessage(made.id);
    scheduled.markScheduledMessageFailed(made.id, "the session is gone");
    scheduled.markScheduledMessageFailed(made.id, "again");
    expect(rows()).toEqual([{ sessionId: id, kind: "notDelivered" }]);
  });

  it("can be migrated again without adding a trigger or losing a row", async () => {
    const id = session();
    events.recordMessageEvent(id, "turnError", 5);
    events.migrateMessageEvents(db);
    events.migrateMessageEvents(db);
    expect(rows()).toEqual([{ sessionId: id, kind: "turnError" }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_message_events_%'").get()).toEqual({ n: 2 });
  });
});
