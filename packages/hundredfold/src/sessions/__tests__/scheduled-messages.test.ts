import { beforeEach, describe, expect, it } from "vitest";
import { initDb } from "../../shared/db.js";
import { createSession } from "../registry.js";
import {
  SCHEDULED_MESSAGES_FAILED_VISIBLE_MS,
  cancelPendingScheduledMessage,
  claimScheduledMessage,
  countPendingScheduledMessages,
  dismissFailedScheduledMessage,
  earliestPendingScheduledSendAt,
  failStrandedScheduledMessages,
  getScheduledMessage,
  insertScheduledMessage,
  listDueScheduledMessageIds,
  listScheduledMessagesFor,
  markScheduledMessageFailed,
  markScheduledMessageSent,
  updatePendingScheduledMessage,
} from "../scheduled-messages.js";

const T0 = new Date("2026-12-14T09:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms).toISOString();

async function session(tag: string) {
  return createSession({ engine: "claude", source: "web", sourceRef: `web:${tag}:${Math.random()}`, employee: null });
}

beforeEach(() => {
  initDb().prepare("DELETE FROM scheduled_messages").run();
});

describe("scheduled_messages store", () => {
  it("inserts a pending row with an smsg_ id and reads it back", async () => {
    const target = await session("t");
    const row = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "later", sendAt: at(60_000) }, T0);
    expect(row.id).toMatch(/^smsg_[0-9a-f]{12}$/);
    expect(row).toMatchObject({ status: "pending", sender: { kind: "operator" }, attachments: [], error: null, sentAt: null, createdAt: T0.toISOString() });
    expect(getScheduledMessage(row.id)).toEqual(row);
  });

  it("round-trips attachments and a session sender", async () => {
    const target = await session("t");
    const sender = await session("s");
    const row = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "session", sessionId: sender.id }, message: "m", attachments: ["f1", "f2"], sendAt: at(1000) }, T0);
    expect(row.sender).toEqual({ kind: "session", sessionId: sender.id });
    expect(row.attachments).toEqual(["f1", "f2"]);
  });

  it("refuses a status or sender kind the CHECK constraints do not name", async () => {
    const target = await session("t");
    const row = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "m", sendAt: at(1000) }, T0);
    expect(() => initDb().prepare("UPDATE scheduled_messages SET status = 'queued' WHERE id = ?").run(row.id)).toThrow(/CHECK/);
    expect(() => initDb().prepare("UPDATE scheduled_messages SET sender_kind = 'robot' WHERE id = ?").run(row.id)).toThrow(/CHECK/);
  });

  it("lists pending rows soonest first, plus failed ones from the last week only", async () => {
    const target = await session("t");
    const other = await session("o");
    const later = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "later", sendAt: at(120_000) }, T0);
    const sooner = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "sooner", sendAt: at(60_000) }, T0);
    const failedRecent = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "f1", sendAt: at(1000) }, T0);
    const failedOld = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "f2", sendAt: at(1000) }, T0);
    const sent = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "s", sendAt: at(1000) }, T0);
    const cancelled = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "c", sendAt: at(1000) }, T0);
    insertScheduledMessage({ targetSessionId: other.id, sender: { kind: "operator" }, message: "elsewhere", sendAt: at(1000) }, T0);
    for (const row of [failedRecent, failedOld, sent]) claimScheduledMessage(row.id, T0);
    markScheduledMessageFailed(failedRecent.id, "no", new Date(T0.getTime() - 60_000));
    markScheduledMessageFailed(failedOld.id, "no", new Date(T0.getTime() - SCHEDULED_MESSAGES_FAILED_VISIBLE_MS - 1000));
    markScheduledMessageSent(sent.id, T0);
    cancelPendingScheduledMessage(cancelled.id, T0);
    expect(listScheduledMessagesFor(target.id, { now: T0 }).map((row) => row.id)).toEqual([failedRecent.id, sooner.id, later.id]);
  });

  it("narrows the list to one session's own sends", async () => {
    const target = await session("t");
    const a = await session("a");
    const b = await session("b");
    const mine = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "session", sessionId: a.id }, message: "mine", sendAt: at(1000) }, T0);
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "session", sessionId: b.id }, message: "theirs", sendAt: at(1000) }, T0);
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "operator", sendAt: at(1000) }, T0);
    expect(listScheduledMessagesFor(target.id, { senderSessionId: a.id, now: T0 }).map((row) => row.id)).toEqual([mine.id]);
  });

  it("counts pending rows per sender, the operator as one sender", async () => {
    const target = await session("t");
    const a = await session("a");
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "session", sessionId: a.id }, message: "1", sendAt: at(1000) }, T0);
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "session", sessionId: a.id }, message: "2", sendAt: at(1000) }, T0);
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "3", sendAt: at(1000) }, T0);
    expect(countPendingScheduledMessages({ kind: "session", sessionId: a.id })).toBe(2);
    expect(countPendingScheduledMessages({ kind: "operator" })).toBe(1);
  });

  it("edits only a pending row", async () => {
    const target = await session("t");
    const row = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "old", sendAt: at(60_000) }, T0);
    const edited = updatePendingScheduledMessage(row.id, { message: "new" }, new Date(T0.getTime() + 5));
    expect(edited).toMatchObject({ message: "new", sendAt: at(60_000) });
    expect(updatePendingScheduledMessage(row.id, { sendAt: at(90_000) })).toMatchObject({ message: "new", sendAt: at(90_000) });
    claimScheduledMessage(row.id);
    expect(updatePendingScheduledMessage(row.id, { message: "too late" })).toBeUndefined();
    expect(getScheduledMessage(row.id)?.message).toBe("new");
  });

  it("claims a pending row exactly once", async () => {
    const target = await session("t");
    const row = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "m", sendAt: at(1000) }, T0);
    expect([claimScheduledMessage(row.id), claimScheduledMessage(row.id)]).toEqual([true, false]);
    expect(getScheduledMessage(row.id)?.status).toBe("sending");
    expect(cancelPendingScheduledMessage(row.id)).toBeUndefined();
  });

  it("settles only a claimed row, and cancels or dismisses only the right states", async () => {
    const target = await session("t");
    const row = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "m", sendAt: at(1000) }, T0);
    expect(markScheduledMessageSent(row.id)).toBeUndefined();
    expect(markScheduledMessageFailed(row.id, "x")).toBeUndefined();
    expect(dismissFailedScheduledMessage(row.id)).toBe(false);
    claimScheduledMessage(row.id);
    expect(markScheduledMessageFailed(row.id, "boom")).toMatchObject({ status: "failed", error: "boom" });
    expect(markScheduledMessageSent(row.id)).toBeUndefined();
    expect(dismissFailedScheduledMessage(row.id)).toBe(true);
    expect(getScheduledMessage(row.id)).toBeUndefined();
  });

  it("marks a sent row with its time and clears nothing else", async () => {
    const target = await session("t");
    const row = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "m", sendAt: at(1000) }, T0);
    claimScheduledMessage(row.id);
    expect(markScheduledMessageSent(row.id, new Date(T0.getTime() + 7))).toMatchObject({ status: "sent", sentAt: new Date(T0.getTime() + 7).toISOString(), error: null });
  });

  it("finds the rows that are due, oldest first, and the next one still to come", async () => {
    const target = await session("t");
    const b = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "b", sendAt: at(-1000) }, T0);
    const a = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "a", sendAt: at(-5000) }, T0);
    insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "future", sendAt: at(30_000) }, T0);
    const cancelled = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "x", sendAt: at(-9000) }, T0);
    cancelPendingScheduledMessage(cancelled.id);
    expect(listDueScheduledMessageIds(T0)).toEqual([a.id, b.id]);
    claimScheduledMessage(a.id);
    claimScheduledMessage(b.id);
    expect(earliestPendingScheduledSendAt()).toBe(T0.getTime() + 30_000);
  });

  it("fails every row left sending, and nothing else", async () => {
    const target = await session("t");
    const stuck = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "stuck", sendAt: at(-1000) }, T0);
    const waiting = insertScheduledMessage({ targetSessionId: target.id, sender: { kind: "operator" }, message: "waiting", sendAt: at(-1000) }, T0);
    claimScheduledMessage(stuck.id);
    const failed = failStrandedScheduledMessages("stopped mid-send", T0);
    expect(failed.map((row) => row.id)).toEqual([stuck.id]);
    expect(getScheduledMessage(stuck.id)).toMatchObject({ status: "failed", error: "stopped mid-send" });
    expect(getScheduledMessage(waiting.id)?.status).toBe("pending");
  });
});
