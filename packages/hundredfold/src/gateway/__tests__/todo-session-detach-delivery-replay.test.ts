import { beforeEach, describe, expect, it } from "vitest";
import {
  callbacks, createParent, dbModule, eventually, makeContext, makeEngine, queueModule, registry, resetCallbackState, workItems,
} from "./helpers/callback-harness.js";
import { postUserMessage, withRouteBackedFetch } from "./helpers/callback-requests.js";
import { detachSessionFromTodo, reattachSessionToTodo } from "../../work-items/todo-detachments.js";

/**
 * Gate T4: a Todo-sourced delivery claimed before a session was detached from the Todo, and tried (or
 * replayed) after it, is dead-lettered `todo-detached` at the message route, before it writes the session's
 * transcript or queue or starts a turn. Nothing it suppressed comes back on re-attach. Real route, outbox and SQLite.
 */

beforeEach(() => {
  resetCallbackState();
  dbModule.initDb().exec("DELETE FROM work_item_session_detachments");
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

/** A Todo with S linked to it, and a mention for S claimed while it was still attached. */
function claimedMention(suffix: string, over: { childTodo?: boolean } = {}) {
  const todo = workItems.createWorkItem({ title: `Work ${suffix}`, status: "executing", source: "delegation" });
  const s = createParent(suffix);
  workItems.linkSession(todo.id, s.id);
  const subject = over.childTodo
    ? workItems.createWorkItem({ title: `Child ${suffix}`, status: "executing", source: "delegation", parentId: todo.id })
    : todo;
  const { delivery } = registry.claimSessionDelivery({
    targetSessionId: s.id, sourceKind: "work-item", sourceId: subject.id,
    sourceAttempt: `mention:${suffix}`, sourceOutcome: "todo-mention", sourceVersion: 1,
    deliveryKind: "todo-mention", payload: { message: "you were tagged", displayMessage: "tagged" },
  });
  return { todo, s, delivery };
}

async function replay(deliveryId: string) {
  const seenPrompts: string[] = [];
  const queue = new queueModule.SessionQueue();
  const context = makeContext(makeEngine(seenPrompts), queue);
  await withRouteBackedFetch(context, {}, async () => {
    await callbacks.deliverClaimedSessionDelivery(deliveryId);
    await settle();
  });
  return seenPrompts;
}

const rowOf = (id: string) => dbModule.initDb().prepare("SELECT status, last_error AS reason FROM callback_deliveries WHERE id = ?").get(id);
const notificationsOf = (sessionId: string) => registry.getMessages(sessionId).filter((message) => message.role === "notification").map((message) => message.content);
const queueRowsOf = (sessionId: string) => dbModule.initDb().prepare("SELECT status FROM queue_items WHERE session_id = ?").all(sessionId);

describe("T4: a Todo delivery claimed before the detach, tried after it", () => {
  it("dead-letters it before it touches the session", async () => {
    const { todo, s, delivery } = claimedMention("t4-detached");
    expect(detachSessionFromTodo({ todoId: todo.id, sessionId: s.id, by: "operator" }).ok).toBe(true);

    const prompts = await replay(delivery.id);

    expect(rowOf(delivery.id)).toEqual({ status: "dead_letter", reason: "todo-detached" });
    expect(notificationsOf(s.id)).toEqual([]);
    expect(queueRowsOf(s.id)).toEqual([]);
    expect(prompts).toEqual([]);
    expect(registry.getSession(s.id)?.status).not.toBe("running");
  });

  it("dead-letters a delivery about a Todo below the one the session detached from", async () => {
    const { todo, s, delivery } = claimedMention("t4-below", { childTodo: true });
    detachSessionFromTodo({ todoId: todo.id, sessionId: s.id, by: "operator" });

    await replay(delivery.id);

    expect(rowOf(delivery.id)).toEqual({ status: "dead_letter", reason: "todo-detached" });
    expect(notificationsOf(s.id)).toEqual([]);
  });

  it("delivers the same delivery when the session was never detached", async () => {
    const { s, delivery } = claimedMention("t4-attached");

    await replay(delivery.id);

    expect(rowOf(delivery.id)).toMatchObject({ status: "accepted" });
    expect(notificationsOf(s.id)).toHaveLength(1);
  });

  it("does not bring back what was suppressed while detached, once the session is re-attached", async () => {
    const { todo, s, delivery } = claimedMention("t4-reattach");
    detachSessionFromTodo({ todoId: todo.id, sessionId: s.id, by: "operator" });
    await replay(delivery.id);
    expect(reattachSessionToTodo({ todoId: todo.id, sessionId: s.id, by: "operator" }).ok).toBe(true);

    const prompts = await replay(delivery.id);

    expect(rowOf(delivery.id)).toEqual({ status: "dead_letter", reason: "todo-detached" });
    expect(notificationsOf(s.id)).toEqual([]);
    expect(prompts).toEqual([]);
  });
});

describe("FR-015: a deliberate send_to_session to a detached session is still delivered", () => {
  it("runs a turn on the message, and dead-letters nothing", async () => {
    const todo = workItems.createWorkItem({ title: "Work deliberate", status: "executing", source: "delegation" });
    const s = createParent("t4-deliberate");
    workItems.linkSession(todo.id, s.id);
    detachSessionFromTodo({ todoId: todo.id, sessionId: s.id, by: "operator" });
    const seenPrompts: string[] = [];
    const queue = new queueModule.SessionQueue();
    const context = makeContext(makeEngine(seenPrompts), queue);

    const sent = await postUserMessage(context, s.id, "a word from the operator");

    expect(sent.status).not.toBe("not_delivered");
    await eventually(() => expect(seenPrompts.filter((prompt) => prompt.includes("a word from the operator"))).toHaveLength(1));
    expect(dbModule.initDb().prepare("SELECT COUNT(*) FROM callback_deliveries WHERE status = 'dead_letter'").pluck().get()).toBe(0);
  });
});
