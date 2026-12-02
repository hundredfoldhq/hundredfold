import { beforeEach, describe, expect, it } from "vitest";
import {
  callbacks, createChild, createParent, dbModule, makeContext, makeEngine, queueModule, registry, resetCallbackState, workItems,
} from "./helpers/callback-harness.js";
import { withRouteBackedFetch } from "./helpers/callback-requests.js";
import { detach } from "../../sessions/detachments.js";

/**
 * G1 judges a delivery claimed before the detach and replayed after it, whatever its source: a session's own
 * update, or a Todo-sourced one (a quiet-child escalation, a Todo-tree wake). It is dead-lettered `detached` at the
 * message route, before it writes the parent's transcript or queue or flips it to running. Real route, outbox and SQLite.
 */

beforeEach(() => {
  resetCallbackState();
  dbModule.initDb().exec("DELETE FROM session_detachments");
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

/** A parent, its child, the child's Todo, and a quiet-child escalation to the parent claimed while the child was still attached. */
function claimedTodoDelivery(suffix: string) {
  const parent = createParent(suffix);
  const child = createChild(parent.id, `${suffix}-child`);
  const todo = workItems.createWorkItem({ title: "Child work", status: "executing", source: "delegation" });
  workItems.linkSession(todo.id, child.id);
  const { delivery } = registry.claimSessionDelivery({
    targetSessionId: parent.id, sourceKind: "work-item", sourceId: todo.id,
    sourceAttempt: "quiet-escalation:stint-1", sourceOutcome: "quiet", sourceVersion: 1,
    deliveryKind: "todo-quiet-escalation", payload: { message: "Todo went quiet", displayMessage: "quiet" },
  });
  return { parent, child, todo, delivery };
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
const suppressedOf = (parentId: string, childId: string) => dbModule.initDb()
  .prepare("SELECT suppressed FROM session_detachments WHERE parent_session_id = ? AND child_session_id = ?").pluck().get(parentId, childId);

describe("G1: a Todo-sourced delivery claimed before the detach, replayed after it", () => {
  it("dead-letters a quiet escalation about a detached child's Todo before it touches the parent", async () => {
    const { parent, child, delivery } = claimedTodoDelivery("replay-quiet");
    detach(parent.id, child.id, "operator");

    const prompts = await replay(delivery.id);

    expect(rowOf(delivery.id)).toEqual({ status: "dead_letter", reason: "detached" });
    expect(notificationsOf(parent.id)).toEqual([]);
    expect(queueRowsOf(parent.id)).toEqual([]);
    expect(prompts).toEqual([]);
    expect(registry.getSession(parent.id)?.status).not.toBe("running");
    expect(suppressedOf(parent.id, child.id)).toBe(1);
  });

  it("delivers the same escalation when the child was never detached", async () => {
    const { parent, delivery } = claimedTodoDelivery("replay-attached");

    await replay(delivery.id);

    expect(rowOf(delivery.id)).toMatchObject({ status: "accepted" });
    expect(notificationsOf(parent.id)).toHaveLength(1);
  });

  it("delivers it again after a re-attach: a re-attach only ends the silencing of what comes next", async () => {
    const { parent, child, delivery } = claimedTodoDelivery("replay-reattached");
    const { reattach } = await import("../../sessions/detachments.js");
    detach(parent.id, child.id, "operator");
    reattach(parent.id, child.id, "operator");

    await replay(delivery.id);

    expect(rowOf(delivery.id)).toMatchObject({ status: "accepted" });
  });
});
