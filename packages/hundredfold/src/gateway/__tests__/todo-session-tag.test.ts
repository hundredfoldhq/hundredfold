import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMentionHarness, mentionTestHome, sessionHeaders } from "./todo-mentions-harness.js";

/**
 * The `~` session tag in a Todo comment: delivered to the one session it names, whatever that session's status and
 * whether or not it is linked to, or was detached from, the Todo; refused, with a reason and before the comment is
 * stored, for a session that takes no message or a caller who may not deliver one. The real comment route, routing and
 * outbox; only the HTTP hop from the outbox to the message route is stood in for.
 */
mentionTestHome("hundredfold-todo-session-tag-");

vi.mock("../../sessions/callbacks.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/callbacks.js")>()),
  deliverClaimedSessionDelivery: async () => "accepted" as const,
}));

let h: Awaited<ReturnType<typeof loadMentionHarness>>;
let detachments: typeof import("../../work-items/todo-detachments.js");
let stopMarker: typeof import("../../sessions/stopped-marker.js");
let db: import("better-sqlite3").Database;
beforeAll(async () => {
  h = await loadMentionHarness();
  detachments = await import("../../work-items/todo-detachments.js");
  stopMarker = await import("../../sessions/stopped-marker.js");
  db = (await import("../../shared/db.js")).initDb();
});

const tagOf = (sessionId: string) => `~${sessionId.slice(0, 8)}`;
/** Every outbox row for the session that was not given up on. */
const sentTo = (sessionId: string) =>
  db.prepare("SELECT delivery_kind FROM callback_deliveries WHERE target_session_id = ? AND status <> 'dead_letter'").pluck().all(sessionId) as string[];
const tagRowsFor = (sessionId: string) => sentTo(sessionId).filter((kind) => kind === "todo-session-tag");
const allTagRows = () => db.prepare("SELECT target_session_id FROM callback_deliveries WHERE delivery_kind = 'todo-session-tag'").pluck().all() as string[];
const commentCount = (todoId: string) => (db.prepare("SELECT COUNT(*) FROM work_item_comments WHERE work_item_id = ?").pluck().get(todoId) as number);
const post = (todoId: string, body: string, as?: string) =>
  h.call("POST", `/api/work-items/${todoId}/comments`, { body }, as ? sessionHeaders(as) : {});

/** A session that is nobody's current worker on the Todo: an old run of `employee`. */
function oldRun(employee: string) {
  return h.employeeSession(employee, "old");
}

beforeEach(() => {
  db.prepare("DELETE FROM callback_deliveries").run();
});

describe("a ~ tag reaches the session it names, and only that one", () => {
  it("delivers into a live (running) session that works the Todo, and into no other", async () => {
    const item = h.store.createWorkItem({ title: "tag live", status: "executing", assignee: "alpha" });
    const worker = h.executing(item.id, "alpha");
    const other = h.employeeSession("bravo");
    const res = await post(item.id, `${tagOf(worker.id)} how is it going?`);
    expect(res.status).toBe(201);
    expect(tagRowsFor(worker.id)).toHaveLength(1);
    expect(sentTo(other.id)).toEqual([]);
    expect(allTagRows()).toEqual([worker.id]);
  });

  it("reaches a turn already running, as the operator's @mention does", async () => {
    const item = h.store.createWorkItem({ title: "tag reach", status: "executing", assignee: "alpha" });
    const worker = h.executing(item.id, "alpha");
    await post(item.id, `${tagOf(worker.id)} one more thing`);
    const payload = db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'todo-session-tag'").pluck().get(worker.id) as string;
    expect(JSON.parse(payload).reachRunningTurn).toBe(true);
    // What the message route does with that row: a running turn is handed it (or it moves to the head of the lane), never cut off.
    const { runningTurnAction } = await import("../message-interrupt.js");
    const route = (reachRunningTurn: boolean) => runningTurnAction({ isNotification: true, prompt: "m", interruptOnNewMessage: true, turnRunning: true, reachRunningTurn });
    expect(route(JSON.parse(payload).reachRunningTurn === true)).toBe("promote");
    expect(route(false)).toBe("queue");
  });

  it("delivers into an idle session", async () => {
    const item = h.store.createWorkItem({ title: "tag idle", status: "executing", assignee: "alpha" });
    const idle = oldRun("alpha");
    h.registry.updateSession(idle.id, { status: "idle" });
    expect((await post(item.id, `${tagOf(idle.id)} a question for you`)).status).toBe(201);
    expect(tagRowsFor(idle.id)).toHaveLength(1);
  });

  it("delivers into a session the operator detached from the Todo, and changes no detachment", async () => {
    const item = h.store.createWorkItem({ title: "tag detached", status: "executing", assignee: "alpha" });
    const worker = h.executing(item.id, "alpha");
    expect(detachments.detachSessionFromTodo({ todoId: item.id, sessionId: worker.id, by: "operator" }).ok).toBe(true);
    const before = detachments.openTodoDetachment(item.id, worker.id);

    expect((await post(item.id, `${tagOf(worker.id)} why did you pick that approach?`)).status).toBe(201);

    expect(tagRowsFor(worker.id)).toHaveLength(1);
    // It is not linked back to the Todo, and the detachment row is the one it was.
    expect(h.registry.getSession(worker.id)?.workItemId ?? null).toBeNull();
    expect(detachments.isDetachedFromTodo(worker.id, item.id)).toBe(true);
    expect(detachments.openTodoDetachment(item.id, worker.id)).toEqual(before);
    // An @mention of the same employee does not reach it: that is what the tag is for.
    await post(item.id, "@alpha are you there?");
    expect(sentTo(worker.id).filter((kind) => kind === "todo-mention")).toEqual([]);
  });

  it("delivers into a session stopped on purpose (the operator's tag is a deliberate start)", async () => {
    const item = h.store.createWorkItem({ title: "tag stopped", status: "executing", assignee: "alpha" });
    const stopped = oldRun("alpha");
    stopMarker.markSessionStopped(stopped.id);
    expect(stopMarker.isStoppedByUser(stopped)).toBe(true);
    expect((await post(item.id, `${tagOf(stopped.id)} are you still there?`)).status).toBe(201);
    expect(tagRowsFor(stopped.id)).toHaveLength(1);
  });

  it("links nothing: a session not on the Todo stays off it", async () => {
    const item = h.store.createWorkItem({ title: "tag no link", status: "executing", assignee: "alpha" });
    const elsewhere = oldRun("bravo");
    await post(item.id, `${tagOf(elsewhere.id)} a question`);
    expect(h.registry.getSession(elsewhere.id)?.workItemId ?? null).toBeNull();
    expect(h.registry.listSessionsByWorkItem(item.id).map((session) => session.id)).not.toContain(elsewhere.id);
  });

  it("tags several sessions in one comment, each once", async () => {
    const item = h.store.createWorkItem({ title: "tag many", status: "executing", assignee: "alpha" });
    const first = oldRun("alpha");
    const second = oldRun("bravo");
    await post(item.id, `${tagOf(first.id)} and ${tagOf(second.id)} and ${tagOf(first.id)} again`);
    expect(allTagRows().sort()).toEqual([first.id, second.id].sort());
  });

  it("delivers a comment once however often routing runs it", async () => {
    const item = h.store.createWorkItem({ title: "tag once", status: "executing", assignee: "alpha" });
    const target = oldRun("alpha");
    const comment = await h.comment(item.id, `${tagOf(target.id)} once`);
    const { routeTodoComment } = await import("../todo-comment-routing.js");
    const stored = (await import("../../work-items/comments.js")).getComment(comment.id)!;
    routeTodoComment(h.context, stored);
    routeTodoComment(h.context, stored);
    expect(tagRowsFor(target.id)).toHaveLength(1);
  });
});

describe("a ~ tag and an @mention for the same session", () => {
  it("deliver once", async () => {
    const item = h.store.createWorkItem({ title: "tag and mention", status: "executing", assignee: "alpha" });
    const worker = h.executing(item.id, "alpha");
    await post(item.id, `@alpha and ${tagOf(worker.id)} please look`);
    expect(sentTo(worker.id)).toHaveLength(1);
  });
});

describe("what is not a tag", () => {
  it("leaves a prefix that names no session as text", async () => {
    const item = h.store.createWorkItem({ title: "tag unknown", status: "executing", assignee: "alpha" });
    const res = await post(item.id, "about ~10000000 tokens of context, and ~deadbeef");
    expect(res.status).toBe(201);
    expect(allTagRows()).toEqual([]);
  });

  it("ignores a tag inside code", async () => {
    const item = h.store.createWorkItem({ title: "tag in code", status: "executing", assignee: "alpha" });
    const target = oldRun("alpha");
    await post(item.id, `run \`echo ${tagOf(target.id)}\`\n\n\`\`\`\n${tagOf(target.id)}\n\`\`\``);
    expect(allTagRows()).toEqual([]);
  });

  it("does not take strikethrough or a longer word for a tag", async () => {
    const item = h.store.createWorkItem({ title: "tag strike", status: "executing", assignee: "alpha" });
    const target = oldRun("alpha");
    const id8 = target.id.slice(0, 8);
    await post(item.id, `~~${id8}~~ and ~${id8}ff and a~${id8}`);
    expect(allTagRows()).toEqual([]);
  });
});

describe("a ~ tag that cannot be delivered refuses the comment, with the reason", () => {
  it("refuses a session that takes no message (a terminal), and stores nothing", async () => {
    const item = h.store.createWorkItem({ title: "tag terminal", status: "executing", assignee: "alpha" });
    const terminal = h.registry.createSession({ engine: "codex", source: "terminal", sourceRef: `terminal:${crypto.randomUUID()}`, connector: "web" });
    const before = commentCount(item.id);
    const res = await post(item.id, `${tagOf(terminal.id)} are you there?`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("session_tag_refused");
    expect(String(res.body.error)).toContain(tagOf(terminal.id));
    expect(commentCount(item.id)).toBe(before);
    expect(allTagRows()).toEqual([]);
  });

  it("refuses an archived session", async () => {
    const item = h.store.createWorkItem({ title: "tag archived", status: "executing", assignee: "alpha" });
    const archived = oldRun("alpha");
    h.registry.updateSession(archived.id, { archivedAt: new Date().toISOString() });
    const res = await post(item.id, `${tagOf(archived.id)} hello`);
    expect(res.status).toBe(409);
    expect(String(res.body.error)).toContain("archived");
  });

  it("refuses a prefix that names two sessions", async () => {
    const item = h.store.createWorkItem({ title: "tag ambiguous", status: "executing", assignee: "alpha" });
    const first = oldRun("alpha");
    const second = oldRun("bravo");
    db.pragma("foreign_keys = OFF");
    db.prepare("UPDATE sessions SET id = ? WHERE id = ?").run(`${first.id.slice(0, 8)}-0000-4000-8000-000000000001`, second.id);
    db.pragma("foreign_keys = ON");
    const res = await post(item.id, `${tagOf(first.id)} which of you?`);
    expect(res.status).toBe(409);
    expect(String(res.body.error)).toContain("more than one session");
    // The picker writes eight characters and the parser reads exactly eight, so the way out is its own chat.
    expect(String(res.body.error)).toContain("from its own chat");
    expect(allTagRows()).toEqual([]);
  });

  it("refuses an agent's tag: only the operator may deliver one", async () => {
    const item = h.store.createWorkItem({ title: "tag agent", status: "executing", assignee: "alpha" });
    const worker = h.executing(item.id, "alpha");
    const target = oldRun("bravo");
    const before = commentCount(item.id);
    const res = await post(item.id, `${tagOf(target.id)} please answer`, worker.id);
    expect(res.status).toBe(403);
    expect(String(res.body.error)).toContain("Only the operator");
    expect(commentCount(item.id)).toBe(before);
    expect(allTagRows()).toEqual([]);
  });

  it("says on the thread when a tag written by another path cannot be delivered", async () => {
    const item = h.store.createWorkItem({ title: "tag listener", status: "executing", assignee: "alpha" });
    const target = oldRun("bravo");
    // A comment recorded without the route's check (a review handoff's note, say) is routed all the same.
    const { addComment } = await import("../../work-items/comments.js");
    addComment({ workItemId: item.id, body: `${tagOf(target.id)} take a look`, author: "alpha", authorKind: "employee" });
    const thread = db.prepare("SELECT body FROM work_item_comments WHERE work_item_id = ? AND author_kind = 'system'").pluck().all(item.id) as string[];
    expect(thread.some((body) => body.includes(`${tagOf(target.id)} was not delivered`))).toBe(true);
    expect(allTagRows()).toEqual([]);
  });
});

describe("the message route takes a tag delivery as a deliberate message", () => {
  const claimTag = (todoId: string, sessionId: string, kind = "todo-session-tag") =>
    h.registry.claimSessionDelivery({
      targetSessionId: sessionId, sourceKind: "work-item", sourceId: todoId, sourceAttempt: `t:${crypto.randomUUID()}`, sourceOutcome: kind,
      sourceVersion: 1, deliveryKind: kind, payload: { message: "a question", displayMessage: "a question" },
    });

  it("starts a stopped session, which an ordinary Todo delivery never does", async () => {
    const item = h.store.createWorkItem({ title: "route stopped", status: "executing", assignee: "alpha" });
    const stopped = oldRun("alpha");
    stopMarker.markSessionStopped(stopped.id);
    const mention = claimTag(item.id, stopped.id, "todo-mention").delivery;
    const refused = await h.call("POST", `/api/sessions/${stopped.id}/message`, { callbackDeliveryId: mention.id });
    expect(refused.status).toBe(409);
    expect(stopMarker.isStoppedByUser(stopped)).toBe(true);

    const tag = claimTag(item.id, stopped.id).delivery;
    const accepted = await h.call("POST", `/api/sessions/${stopped.id}/message`, { callbackDeliveryId: tag.id });
    expect(accepted.status).toBe(200);
    expect(stopMarker.isStoppedByUser(h.registry.getSession(stopped.id)!)).toBe(false);
  });

  it("is delivered to a detached session, which an ordinary Todo delivery is not", async () => {
    const item = h.store.createWorkItem({ title: "route detached", status: "executing", assignee: "alpha" });
    const worker = h.executing(item.id, "alpha");
    expect(detachments.detachSessionFromTodo({ todoId: item.id, sessionId: worker.id, by: "operator" }).ok).toBe(true);
    // The claim gate refuses an ordinary delivery; a tag's is claimed.
    expect(h.registry.isTodoDetachedRefusal(claimTag(item.id, worker.id, "todo-mention").delivery)).toBe(true);
    const tag = claimTag(item.id, worker.id).delivery;
    expect(h.registry.isTodoDetachedRefusal(tag)).toBe(false);
    const accepted = await h.call("POST", `/api/sessions/${worker.id}/message`, { callbackDeliveryId: tag.id });
    expect(accepted.status).toBe(200);
    expect(detachments.isDetachedFromTodo(worker.id, item.id)).toBe(true);
  });
});
