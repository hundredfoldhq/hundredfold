import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { as, call, context, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import { initDb } from "../../shared/db.js";
import type { Session } from "../../shared/types.js";
import { TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE } from "../../mcp/identity.js";
import { SCHEDULED_MESSAGES_PENDING_CAP, claimScheduledMessage, getScheduledMessage, insertScheduledMessage, markScheduledMessageFailed } from "../../sessions/scheduled-messages.js";
import { readSendAt } from "../scheduled-messages-api.js";
import { archiveSession, getSession } from "../../sessions/registry.js";
import { archiveDoneTodoTree, archiveSettledSession, createBusyCheck, recheckPendingArchives } from "../../sessions/todo-archive.js";
import { getPendingArchive } from "../../sessions/todo-archive-pending.js";
import { transition } from "../../work-items/transitions.js";
import { sweepScheduledMessages, stopScheduledMessageTicker } from "../../sessions/scheduled-message-ticker.js";

/**
 * Send-later messages over the real `handleApiRequest`: the five routes and the
 * serialised shape, and the fire, which goes back through the same handler over a
 * stand-in for the gateway's loopback, so every guard on `/message` judges it at
 * the moment it fires. Names are invented; the org is the scoped-caller fixture.
 */

let registry: Awaited<ReturnType<typeof startScopedHarness>>["registry"];
let workItems: Awaited<ReturnType<typeof startScopedHarness>>["workItems"];
let coo: Session; // an unscoped session
let target: Session; // an unscoped session to message
let dev: Session; // side-dev, scoped to side-project
let qa: Session; // side-qa, scoped to side-project
let eng: Session; // eng-dev, unscoped
let outsider: Session; // other-dev, scoped to other-side
const events: Array<[string, unknown]> = [];

const operator = (method: string, url: string, body?: unknown) => call(method, url, body);
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
const unknownSession = "00000000-0000-4000-8000-000000000000";

function row(over: { sender?: "operator" | Session; target?: Session; message?: string; sendAt?: string } = {}) {
  return insertScheduledMessage({
    targetSessionId: (over.target ?? target).id,
    sender: !over.sender || over.sender === "operator" ? { kind: "operator" } : { kind: "session", sessionId: over.sender.id },
    message: over.message ?? "later",
    sendAt: over.sendAt ?? inAnHour(),
  });
}

function dueNow(id: string): void {
  initDb().prepare("UPDATE scheduled_messages SET send_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), id);
}

const delivered = (session: Session, text: string) => registry.getMessages(session.id).some((message) => message.content.includes(text));

beforeAll(async () => {
  ({ registry, workItems } = await startScopedHarness());
  coo = await sessionOf(null);
  target = await sessionOf(null);
  dev = await sessionOf("side-dev");
  qa = await sessionOf("side-qa");
  eng = await sessionOf("eng-dev");
  outsider = await sessionOf("other-dev");
  (context as unknown as { emit: (event: string, payload: unknown) => void }).emit = (event, payload) => { events.push([event, payload]); };
  // The gateway's loopback: the stand-in answers from the same handler a real request would reach.
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const reply = await call(init.method ?? "GET", `${pathname}${search}`, JSON.parse(String(init.body)), init.headers as Record<string, string>);
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
  stopScheduledMessageTicker();
});

beforeEach(() => {
  initDb().prepare("DELETE FROM scheduled_messages").run();
  events.length = 0;
});

describe("POST /api/sessions/:id/scheduled-messages", () => {
  it("schedules as the operator and answers 201 with the contracted shape", async () => {
    const sendAt = inAnHour();
    const made = await operator("POST", `/api/sessions/${target.id}/scheduled-messages`, { message: "ship it", sendAt });
    expect(made.status).toBe(201);
    const { scheduledMessage } = made.body;
    expect(Object.keys(scheduledMessage).sort()).toEqual(["attachments", "createdAt", "from", "id", "message", "sendAt", "sessionId", "status", "updatedAt"]);
    expect(scheduledMessage).toMatchObject({ sessionId: target.id, message: "ship it", attachments: [], sendAt, status: "pending", from: { kind: "operator" } });
    expect(scheduledMessage.id).toMatch(/^smsg_[0-9a-f]{12}$/);
    expect(events).toContainEqual(["scheduled-messages:updated", { sessionId: target.id }]);
  });

  it("normalises the time to an instant, and keeps the operator's attachments", async () => {
    const made = await operator("POST", `/api/sessions/${target.id}/scheduled-messages`, {
      message: "m", sendAt: new Date(Date.now() + 7_200_000).toISOString().replace("Z", "+00:00"), attachments: ["file-1"],
    });
    expect(made.status).toBe(201);
    expect(made.body.scheduledMessage.sendAt).toMatch(/Z$/);
    expect(made.body.scheduledMessage.attachments).toEqual(["file-1"]);
  });

  it("accepts a real leap day and the last second of a real day", () => {
    const now = Date.parse("2028-01-01T00:00:00Z");
    expect(readSendAt("2028-02-29T12:00:00Z", now)).toEqual({ ok: true, value: "2028-02-29T12:00:00.000Z" });
    expect(readSendAt("2028-04-30T23:59:59+02:00", now)).toEqual({ ok: true, value: "2028-04-30T21:59:59.000Z" });
    expect(readSendAt("2028-02-30T12:00:00Z", now).ok).toBe(false);
  });

  it("schedules as a session, naming it and its employee in `from`", async () => {
    const made = await as(eng.id)("POST", `/api/sessions/${target.id}/scheduled-messages`, { message: "remind me", sendAt: inAnHour() });
    expect(made.status).toBe(201);
    expect(made.body.scheduledMessage.from).toEqual({ kind: "session", sessionId: eng.id, employee: "eng-dev" });
  });

  it.each([
    ["no time", { message: "m" }, /sendAt must be an ISO 8601 timestamp with a time zone/],
    ["a date with no time", { message: "m", sendAt: "2099-01-01" }, /sendAt must be an ISO 8601 timestamp with a time zone/],
    ["a time with no zone", { message: "m", sendAt: "2099-01-01T09:00:00" }, /sendAt must be an ISO 8601 timestamp with a time zone/],
    ["words", { message: "m", sendAt: "tomorrow at nine" }, /sendAt must be an ISO 8601 timestamp with a time zone/],
    ["a number", { message: "m", sendAt: 4102444800000 }, /sendAt must be an ISO 8601 timestamp with a time zone/],
    ["a 29th of February in a common year", { message: "m", sendAt: "2027-02-29T00:00:00Z" }, /sendAt must be an ISO 8601/],
    ["a 30th of February", { message: "m", sendAt: "2026-02-30T00:00:00Z" }, /sendAt must be an ISO 8601/],
    ["a 31st of April", { message: "m", sendAt: "2027-04-31T09:00:00Z" }, /sendAt must be an ISO 8601/],
    ["an hour that does not exist", { message: "m", sendAt: "2027-04-30T25:00:00Z" }, /sendAt must be an ISO 8601/],
    ["a minute that does not exist", { message: "m", sendAt: "2027-04-30T09:61:00Z" }, /sendAt must be an ISO 8601/],
    ["a time in the past", { message: "m", sendAt: "2020-01-01T00:00:00Z" }, /in the past: send it now instead/],
    ["a time a year and a day out", { message: "m", sendAt: new Date(Date.now() + 367 * 86_400_000).toISOString() }, /more than 366 days ahead/],
    ["no message", { sendAt: "2099-01-01T00:00:00Z" }, /message is required/],
    ["a blank message", { message: "   ", sendAt: "2099-01-01T00:00:00Z" }, /message is empty/],
    ["attachments that are not a list", { message: "m", sendAt: inAnHour(), attachments: "f" }, /attachments must be an array/],
    ["attachments that are not ids", { message: "m", sendAt: inAnHour(), attachments: [1] }, /attachments must be an array/],
  ])("answers 400 for %s", async (_name, body, message) => {
    const refused = await operator("POST", `/api/sessions/${target.id}/scheduled-messages`, body);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(message);
  });

  it("answers 400 for a body that is not an object", async () => {
    expect((await operator("POST", `/api/sessions/${target.id}/scheduled-messages`, ["x"])).status).toBe(400);
  });

  it("answers 404 for an unknown target and 409 for a terminal one, in /message's words", async () => {
    const unknown = await operator("POST", `/api/sessions/${unknownSession}/scheduled-messages`, { message: "m", sendAt: inAnHour() });
    const unknownSend = await operator("POST", `/api/sessions/${unknownSession}/message`, { message: "m" });
    expect({ status: unknown.status, body: unknown.body }).toEqual({ status: 404, body: unknownSend.body });
    const { createSession } = await import("../../sessions/registry.js");
    const terminal = createSession({ engine: "terminal", source: "terminal", sourceRef: `term:${Math.random()}`, employee: null });
    const refused = await operator("POST", `/api/sessions/${terminal.id}/scheduled-messages`, { message: "m", sendAt: inAnHour() });
    const refusedSend = await operator("POST", `/api/sessions/${terminal.id}/message`, { message: "m" });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual(refusedSend.body);
  });

  it("refuses a session that addresses itself, in /message's words", async () => {
    const own = await as(eng.id)("POST", `/api/sessions/${eng.id}/scheduled-messages`, { message: "m", sendAt: inAnHour() });
    const ownSend = await as(eng.id)("POST", `/api/sessions/${eng.id}/message`, { message: "m" });
    expect(own.status).toBe(400);
    expect(own.body).toEqual(ownSend.body);
  });

  it("refuses attachments from a session, whose send carries text", async () => {
    const refused = await as(eng.id)("POST", `/api/sessions/${target.id}/scheduled-messages`, { message: "m", sendAt: inAnHour(), attachments: ["f"] });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/only by the operator/);
  });

  it("fails closed for a tool call that lost its identity", async () => {
    const lost = await call("POST", `/api/sessions/${target.id}/scheduled-messages`, { message: "m", sendAt: inAnHour() }, { [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE });
    expect(lost.status).toBe(403);
    expect(lost.body.error).toMatch(/caller identity unavailable/);
    expect(initDb().prepare("SELECT COUNT(*) FROM scheduled_messages").pluck().get()).toBe(0);
  });

  it("allows 100 waiting sends per sender, and says so past that", async () => {
    for (let i = 0; i < SCHEDULED_MESSAGES_PENDING_CAP; i += 1) row({ sender: eng });
    const body = { message: "one more", sendAt: inAnHour() };
    const over = await as(eng.id)("POST", `/api/sessions/${target.id}/scheduled-messages`, body);
    expect(over.status).toBe(409);
    expect(over.body.error).toMatch(/At most 100 messages/);
    expect((await as(coo.id)("POST", `/api/sessions/${target.id}/scheduled-messages`, body)).status).toBe(201);
    expect((await operator("POST", `/api/sessions/${target.id}/scheduled-messages`, body)).status).toBe(201);
    // A sent or cancelled one no longer counts.
    const first = (initDb().prepare("SELECT id FROM scheduled_messages WHERE sender_session_id = ? LIMIT 1").pluck().get(eng.id)) as string;
    expect((await as(eng.id)("DELETE", `/api/scheduled-messages/${first}`)).status).toBe(200);
    expect((await as(eng.id)("POST", `/api/sessions/${target.id}/scheduled-messages`, body)).status).toBe(201);
  });
});

describe("GET /api/sessions/:id/scheduled-messages", () => {
  it("lists the pending and recently failed sends, soonest first, and nothing settled", async () => {
    const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
    const later = row({ message: "later", sendAt: minutes(120) });
    const sooner = row({ message: "sooner", sendAt: minutes(60) });
    const failed = row({ message: "failed", sendAt: minutes(30) });
    const sent = row({ message: "sent", sendAt: minutes(10) });
    claimScheduledMessage(failed.id);
    markScheduledMessageFailed(failed.id, "The target was stopped.");
    claimScheduledMessage(sent.id);
    initDb().prepare("UPDATE scheduled_messages SET status = 'sent', sent_at = ? WHERE id = ?").run(new Date().toISOString(), sent.id);
    const listed = await operator("GET", `/api/sessions/${target.id}/scheduled-messages`);
    expect(listed.status).toBe(200);
    expect(Object.keys(listed.body)).toEqual(["scheduledMessages"]);
    expect(listed.body.scheduledMessages.map((entry: { id: string }) => entry.id)).toEqual([failed.id, sooner.id, later.id]);
    expect(listed.body.scheduledMessages[0]).toMatchObject({ status: "failed", error: "The target was stopped." });
  });

  it("shows the operator every send and a session only its own", async () => {
    const mine = row({ sender: eng });
    const theirs = row({ sender: coo });
    const operators = row();
    const asOperator = (await operator("GET", `/api/sessions/${target.id}/scheduled-messages`)).body.scheduledMessages.map((entry: { id: string }) => entry.id);
    expect(asOperator.sort()).toEqual([mine.id, theirs.id, operators.id].sort());
    const asSession = (await as(eng.id)("GET", `/api/sessions/${target.id}/scheduled-messages`)).body.scheduledMessages.map((entry: { id: string }) => entry.id);
    expect(asSession).toEqual([mine.id]);
  });

  it("answers 404 for an unknown session", async () => {
    expect((await operator("GET", `/api/sessions/${unknownSession}/scheduled-messages`)).status).toBe(404);
  });
});

describe("PATCH /api/scheduled-messages/:id", () => {
  it("edits the text and the time of a pending send, for its sender", async () => {
    const mine = row({ sender: eng });
    const sendAt = new Date(Date.now() + 10_800_000).toISOString();
    const edited = await as(eng.id)("PATCH", `/api/scheduled-messages/${mine.id}`, { message: "changed", sendAt });
    expect(edited.status).toBe(200);
    expect(edited.body.scheduledMessage).toMatchObject({ id: mine.id, message: "changed", sendAt, status: "pending" });
    expect(events).toContainEqual(["scheduled-messages:updated", { sessionId: target.id }]);
  });

  it("lets the operator edit a session's send, and keeps the other field", async () => {
    const mine = row({ sender: eng, message: "keep me" });
    const edited = await operator("PATCH", `/api/scheduled-messages/${mine.id}`, { sendAt: new Date(Date.now() + 10_800_000).toISOString() });
    expect(edited.status).toBe(200);
    expect(edited.body.scheduledMessage.message).toBe("keep me");
  });

  it("refuses anyone but the sender or the operator", async () => {
    const mine = row({ sender: eng });
    const refused = await as(coo.id)("PATCH", `/api/scheduled-messages/${mine.id}`, { message: "mine now" });
    expect(refused.status).toBe(403);
    expect(getScheduledMessage(mine.id)?.message).toBe("later");
    const operators = row();
    expect((await as(eng.id)("PATCH", `/api/scheduled-messages/${operators.id}`, { message: "x" })).status).toBe(403);
  });

  it("refuses a send that is no longer pending", async () => {
    for (const status of ["sending", "sent", "cancelled", "failed"]) {
      const made = row();
      initDb().prepare("UPDATE scheduled_messages SET status = ? WHERE id = ?").run(status, made.id);
      const refused = await operator("PATCH", `/api/scheduled-messages/${made.id}`, { message: "late" });
      expect({ status, code: refused.status }).toEqual({ status, code: 409 });
      expect(refused.body.error).toMatch(new RegExp(`this one is ${status}`));
    }
  });

  it.each([
    ["nothing to change", {}, /Give a message or a sendAt/],
    ["a blank message", { message: " " }, /message is empty/],
    ["a time in the past", { sendAt: "2020-01-01T00:00:00Z" }, /in the past/],
    ["a time that is not a time", { sendAt: "soon" }, /sendAt must be an ISO 8601/],
  ])("answers 400 for %s", async (_name, body, message) => {
    const made = row();
    const refused = await operator("PATCH", `/api/scheduled-messages/${made.id}`, body);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(message);
    expect(getScheduledMessage(made.id)?.message).toBe("later");
  });

  it("answers 404 for an unknown id", async () => {
    expect((await operator("PATCH", "/api/scheduled-messages/smsg_000000000000", { message: "x" })).status).toBe(404);
  });
});

describe("DELETE /api/scheduled-messages/:id", () => {
  it("cancels a pending send, which then never goes", async () => {
    const made = row({ sender: eng });
    dueNow(made.id);
    const cancelled = await as(eng.id)("DELETE", `/api/scheduled-messages/${made.id}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.scheduledMessage).toMatchObject({ id: made.id, status: "cancelled" });
    expect(await sweepScheduledMessages()).toBe(0);
    expect(delivered(target, "later")).toBe(false);
    expect(events).toContainEqual(["scheduled-messages:updated", { sessionId: target.id }]);
  });

  it("dismisses a failed send by deleting it", async () => {
    const made = row();
    claimScheduledMessage(made.id);
    markScheduledMessageFailed(made.id, "no");
    const dismissed = await operator("DELETE", `/api/scheduled-messages/${made.id}`);
    expect(dismissed.status).toBe(200);
    expect(dismissed.body).toEqual({ id: made.id, dismissed: true });
    expect(getScheduledMessage(made.id)).toBeUndefined();
  });

  it("refuses a send that has gone, or was cancelled already", async () => {
    for (const status of ["sending", "sent", "cancelled"]) {
      const made = row();
      initDb().prepare("UPDATE scheduled_messages SET status = ? WHERE id = ?").run(status, made.id);
      const refused = await operator("DELETE", `/api/scheduled-messages/${made.id}`);
      expect({ status, code: refused.status }).toEqual({ status, code: 409 });
    }
  });

  it("refuses anyone but the sender or the operator, and answers 404 for an unknown id", async () => {
    const made = row({ sender: eng });
    expect((await as(coo.id)("DELETE", `/api/scheduled-messages/${made.id}`)).status).toBe(403);
    expect(getScheduledMessage(made.id)?.status).toBe("pending");
    expect((await operator("DELETE", "/api/scheduled-messages/smsg_000000000000")).status).toBe(404);
  });
});

describe("POST /api/scheduled-messages/:id/send", () => {
  it("sends an operator's message now, once, as a message from the operator", async () => {
    const made = row({ message: "now, please" });
    const sent = await operator("POST", `/api/scheduled-messages/${made.id}/send`);
    expect(sent.status).toBe(200);
    expect(sent.body.scheduledMessage).toMatchObject({ id: made.id, status: "sent" });
    expect(sent.body.scheduledMessage.sentAt).toBeTruthy();
    const landed = registry.getMessages(target.id).filter((message) => message.content === "now, please");
    expect(landed).toHaveLength(1);
    expect(landed[0].role).toBe("user");
    expect((await operator("POST", `/api/scheduled-messages/${made.id}/send`)).status).toBe(409);
    expect(registry.getMessages(target.id).filter((message) => message.content === "now, please")).toHaveLength(1);
  });

  it("sends a session's message now as that session, so the target sees who it is from", async () => {
    const made = row({ sender: eng, message: "from your colleague" });
    const sent = await as(eng.id)("POST", `/api/scheduled-messages/${made.id}/send`);
    expect(sent.status).toBe(200);
    const landed = registry.getMessages(target.id).find((message) => message.content.includes("from your colleague"))!;
    expect(landed.role).toBe("notification");
    expect(JSON.stringify(landed)).toContain(eng.id);
  });

  it("answers with the route's refusal and keeps the row, failed, when the send is refused", async () => {
    const made = row({ sender: dev, target: eng, message: "out of bounds" });
    const refused = await as(dev.id)("POST", `/api/scheduled-messages/${made.id}/send`);
    expect(refused.status).toBe(404);
    expect(refused.body.scheduledMessage).toMatchObject({ id: made.id, status: "failed" });
    expect(delivered(eng, "out of bounds")).toBe(false);
  });

  it("refuses anyone but the sender or the operator", async () => {
    const made = row({ sender: eng });
    expect((await as(coo.id)("POST", `/api/scheduled-messages/${made.id}/send`)).status).toBe(403);
    expect(getScheduledMessage(made.id)?.status).toBe("pending");
  });
});

describe("the fire judges the send as it stands then, as /message would", () => {
  it("fails a scoped session's send to a session outside its department, and says what /message says", async () => {
    // Scheduled while the target was inside D; the target has since moved out.
    const made = await as(dev.id)("POST", `/api/sessions/${qa.id}/scheduled-messages`, { message: "after the move", sendAt: inAnHour() });
    expect(made.status).toBe(201);
    initDb().prepare("UPDATE sessions SET scope_department = 'other-side' WHERE id = ?").run(qa.id);
    dueNow(made.body.scheduledMessage.id);
    const direct = await as(dev.id)("POST", `/api/sessions/${qa.id}/message`, { message: "directly" });
    expect(await sweepScheduledMessages()).toBe(1);
    const failed = getScheduledMessage(made.body.scheduledMessage.id)!;
    expect(failed.status).toBe("failed");
    expect(direct.status).toBe(404);
    expect(failed.error).toBe(direct.body.error);
    expect(delivered(qa, "after the move")).toBe(false);
    initDb().prepare("UPDATE sessions SET scope_department = 'side-project' WHERE id = ?").run(qa.id);
  });

  it("counts a send the stopped-session guard refuses as not delivered once, whether the route or the scheduled row reports it", async () => {
    const { markSessionStopped, clearSessionStopped } = await import("../../sessions/stopped-marker.js");
    const count = () => (initDb().prepare("SELECT COUNT(*) AS n FROM message_events WHERE kind = 'notDelivered' AND session_id = ?").get(target.id) as { n: number }).n;
    markSessionStopped(target.id);
    try {
      // A session's send to a session the operator stopped is refused; the operator's own send restarts it, so only the session's is.
      const before = count();
      const made = row({ sender: eng, message: "refused by the stopped guard" });
      dueNow(made.id);
      await sweepScheduledMessages();
      expect(getScheduledMessage(made.id)?.status).toBe("failed");
      expect(count() - before).toBe(1);
      // The same refusal asked for directly is counted by the route, once.
      const direct = await as(eng.id)("POST", `/api/sessions/${target.id}/message`, { message: "directly" });
      expect(direct.status).toBe(409);
      expect(count() - before).toBe(2);
    } finally {
      clearSessionStopped(target.id);
    }
  });

  it("counts a send the message guards refuse as not delivered once, whether the route or the scheduled row reports it", async () => {
    const count = () => (initDb().prepare("SELECT COUNT(*) AS n FROM message_events WHERE kind = 'notDelivered' AND session_id = ?").get(eng.id) as { n: number }).n;
    // Scheduling to yourself is refused up front, so the row is written directly: the fire then meets the guards.
    const before = count();
    const made = row({ sender: eng, target: eng, message: "refused by the guards" });
    dueNow(made.id);
    await sweepScheduledMessages();
    expect(getScheduledMessage(made.id)?.status).toBe("failed");
    expect(count() - before).toBe(1);
    // The same refusal asked for directly is counted by the route, once.
    const direct = await as(eng.id)("POST", `/api/sessions/${eng.id}/message`, { message: "directly" });
    expect(direct.status).toBeGreaterThanOrEqual(400);
    expect(getScheduledMessage(made.id)?.error).toBe(direct.body.error);
    expect(count() - before).toBe(2);
  });

  it("sends the same message when the target is still inside the department", async () => {
    const made = await as(dev.id)("POST", `/api/sessions/${qa.id}/scheduled-messages`, { message: "inside the line", sendAt: inAnHour() });
    dueNow(made.body.scheduledMessage.id);
    expect(await sweepScheduledMessages()).toBe(1);
    expect(getScheduledMessage(made.body.scheduledMessage.id)?.status).toBe("sent");
    expect(delivered(qa, "inside the line")).toBe(true);
  });

  it("fails a send whose sender has since been moved into a department the target is not in", async () => {
    const made = await as(eng.id)("POST", `/api/sessions/${target.id}/scheduled-messages`, { message: "now scoped", sendAt: inAnHour() });
    initDb().prepare("UPDATE sessions SET scope_department = 'side-project' WHERE id = ?").run(eng.id);
    dueNow(made.body.scheduledMessage.id);
    await sweepScheduledMessages();
    expect(getScheduledMessage(made.body.scheduledMessage.id)?.status).toBe("failed");
    expect(delivered(target, "now scoped")).toBe(false);
    initDb().prepare("UPDATE sessions SET scope_department = NULL WHERE id = ?").run(eng.id);
  });

  it("does not hold the operator to a department: its send to a scoped session goes", async () => {
    const made = row({ target: outsider, message: "operator reaches anyone" });
    dueNow(made.id);
    await sweepScheduledMessages();
    expect(getScheduledMessage(made.id)?.status).toBe("sent");
    expect(delivered(outsider, "operator reaches anyone")).toBe(true);
  });
});

describe("a department-scoped caller on the routes", () => {
  const body = () => ({ message: "scoped", sendAt: inAnHour() });

  it("schedules, lists and edits inside its department", async () => {
    const made = await as(dev.id)("POST", `/api/sessions/${qa.id}/scheduled-messages`, body());
    expect(made.status).toBe(201);
    const id = made.body.scheduledMessage.id;
    expect((await as(dev.id)("GET", `/api/sessions/${qa.id}/scheduled-messages`)).body.scheduledMessages.map((entry: { id: string }) => entry.id)).toEqual([id]);
    expect((await as(dev.id)("PATCH", `/api/scheduled-messages/${id}`, { message: "edited" })).status).toBe(200);
    expect((await as(dev.id)("POST", `/api/scheduled-messages/${id}/send`)).status).toBe(200);
  });

  it("reaches a session outside its department as it reaches an unknown one", async () => {
    for (const outside of [eng, outsider, coo]) {
      const scheduled = await as(dev.id)("POST", `/api/sessions/${outside.id}/scheduled-messages`, body());
      const unknown = await as(dev.id)("POST", `/api/sessions/${unknownSession}/scheduled-messages`, body());
      expect({ status: scheduled.status, body: scheduled.body }).toEqual({ status: unknown.status, body: unknown.body });
      const listed = await as(dev.id)("GET", `/api/sessions/${outside.id}/scheduled-messages`);
      const listedUnknown = await as(dev.id)("GET", `/api/sessions/${unknownSession}/scheduled-messages`);
      expect({ status: listed.status, body: listed.body }).toEqual({ status: listedUnknown.status, body: listedUnknown.body });
    }
  });

  it("may send to its own requester, like /message", async () => {
    const child = await sessionOf("side-dev", { parentSessionId: coo.id });
    expect((await as(child.id)("POST", `/api/sessions/${coo.id}/scheduled-messages`, body())).status).toBe(201);
  });

  it("sees a send it did not schedule as an unknown id, whoever did", async () => {
    const operators = row({ target: qa });
    const colleagues = row({ target: qa, sender: qa });
    const unknown = await as(dev.id)("PATCH", "/api/scheduled-messages/smsg_000000000000", { message: "x" });
    for (const id of [operators.id, colleagues.id]) {
      for (const [method, suffix] of [["PATCH", ""], ["DELETE", ""], ["POST", "/send"]] as const) {
        const reply = await as(dev.id)(method, `/api/scheduled-messages/${id}${suffix}`, method === "PATCH" ? { message: "x" } : undefined);
        expect({ id, method, status: reply.status }).toEqual({ id, method, status: 404 });
        expect(reply.body).toEqual(unknown.body);
      }
      expect(getScheduledMessage(id)?.status).toBe("pending");
    }
  });
});

describe("a route does not skip the claim", () => {
  it("a send-now of a row the ticker already claimed is refused, not sent twice", async () => {
    const made = row();
    claimScheduledMessage(made.id);
    const refused = await operator("POST", `/api/scheduled-messages/${made.id}/send`);
    expect(refused.status).toBe(409);
    expect(delivered(target, "later")).toBe(false);
  });
});

describe("a send to an archived chat", () => {
  it("send-now brings the chat back, delivers into it, and tells the session list", async () => {
    const archived = await sessionOf(null);
    archiveSession(archived.id);
    const made = row({ target: archived });
    const sent = await operator("POST", `/api/scheduled-messages/${made.id}/send`);
    expect(sent.status).toBe(200);
    expect(getSession(archived.id)?.archivedAt).toBeNull();
    expect(delivered(archived, "later")).toBe(true);
    expect(events).toContainEqual(["session:updated", { sessionId: archived.id }]);
  });

  it("the sweep does the same for a row that fell due", async () => {
    const archived = await sessionOf(null);
    archiveSession(archived.id);
    const made = row({ target: archived });
    dueNow(made.id);
    await sweepScheduledMessages({ onTargetUnarchived: (sessionId) => context.emit("session:updated", { sessionId }) });
    expect(getSession(archived.id)?.archivedAt).toBeNull();
    expect(delivered(archived, "later")).toBe(true);
  });
});

describe("a send to a chat the Todo-done archive took, and that archive's sweeps", () => {
  const queued = new Set<string>();
  const env = () => {
    const pendingInMemory = (key: string) => (queued.has(key) ? 1 : 0);
    return { emit: (() => {}) as never, pendingInMemory, busyCheck: createBusyCheck({ pendingInMemory }) };
  };
  /** A done top-level Todo with a session of its own, archived by the done trigger (or waiting to be, when `busy`). */
  async function doneTodoSession(busy: boolean) {
    const root = workItems.createWorkItem({ title: "Finished work", status: "executing" });
    const session = await sessionOf("eng-dev");
    workItems.linkSession(root.id, session.id, "delegation", "execute", { via: "delegation" });
    if (busy) queued.add(session.sessionKey || session.sourceRef);
    transition(root.id, "done", "operator", { human: true });
    archiveDoneTodoTree(root.id, env());
    return { root, session };
  }
  /** Every pass the archive makes on its own: the periodic re-check, and the settle of the turn the message started. */
  const sweep = (session: Session) => {
    queued.clear();
    recheckPendingArchives(env());
    archiveSettledSession(session, env());
  };

  it("keeps an auto-archived chat unarchived through the sweep once a scheduled message was delivered into it", async () => {
    const { session } = await doneTodoSession(false);
    expect(getSession(session.id)?.archivedAt).toBeTruthy();
    const made = row({ target: session });
    expect((await operator("POST", `/api/scheduled-messages/${made.id}/send`)).status).toBe(200);
    expect(getSession(session.id)?.archivedAt).toBeNull();
    sweep(session);
    expect(getSession(session.id)?.archivedAt).toBeNull();
  });

  it("does not let the sweep archive a chat that was waiting for its turn to end when a scheduled message arrived", async () => {
    const { session } = await doneTodoSession(true);
    expect(getPendingArchive(session.id)).toBeDefined();
    expect(getSession(session.id)?.archivedAt).toBeFalsy();
    const made = row({ target: session });
    expect((await operator("POST", `/api/scheduled-messages/${made.id}/send`)).status).toBe(200);
    expect(getPendingArchive(session.id)).toBeUndefined();
    sweep(session);
    expect(getSession(session.id)?.archivedAt).toBeFalsy();
  });

  it("leaves it archived when the send was refused", async () => {
    const { session } = await doneTodoSession(false);
    const made = row({ target: session, sender: qa }); // a session sender outside the target's reach: the route refuses it
    dueNow(made.id);
    await sweepScheduledMessages({});
    expect(getScheduledMessage(made.id)?.status).toBe("failed");
    expect(getSession(session.id)?.archivedAt).toBeTruthy();
  });
});
