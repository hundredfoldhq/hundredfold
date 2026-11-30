import { Readable } from "node:stream";
import { beforeEach, describe, expect, it } from "vitest";
import {
  acceptWithoutExecuting,
  api,
  callbacks,
  completeChildAttempt,
  createChild,
  createParent,
  dbModule,
  eventually,
  makeContext,
  queueModule,
  registry,
  resetCallbackState,
  type ApiContext,
} from "./helpers/callback-harness.js";
import { makeResponse, withRouteBackedFetch } from "./helpers/callback-requests.js";
import { detach } from "../../sessions/detachments.js";
import { resumePendingWebQueueItems } from "../callback-queue-recovery.js";
import type { Engine, EngineRunOpts } from "../../shared/types.js";

/**
 * G5: a wake already accepted into the parent's queue is judged again when it is
 * about to run. A detach that landed after acceptance (written here straight to the
 * store, as a detach that raced the accept would be) must stop the turn, whether the
 * live queue reaches the row or boot replay does. Real route, queue and SQLite.
 */

beforeEach(() => {
  resetCallbackState();
  dbModule.initDb().exec("DELETE FROM session_detachments");
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

/** An engine that holds the turn started by "hold" until the test opens the gate; every other turn runs and ends. */
function holdingEngine() {
  const prompts: string[] = [];
  const gates: Array<() => void> = [];
  const engine: Engine = {
    name: "stub",
    run: async (opts: EngineRunOpts) => {
      prompts.push(opts.prompt);
      if (opts.prompt === "hold") await new Promise<void>((resolve) => gates.push(resolve));
      return { sessionId: `stub-${prompts.length}`, result: `ok ${prompts.length}` };
    },
  };
  return { engine, prompts, gates };
}

async function postUserMessage(context: ApiContext, sessionId: string, message: string) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ message }))]), {
    method: "POST",
    url: `/api/sessions/${sessionId}/message`,
    headers: { host: "gateway.test", authorization: "Bearer test-token", "content-type": "application/json" },
  });
  const captured = makeResponse();
  await api.handleApiRequest(req as never, captured.res, context);
  return captured;
}

const deliveriesFrom = (sourceId: string) => dbModule.initDb()
  .prepare("SELECT delivery_kind AS kind, status, last_error AS reason FROM callback_deliveries WHERE source_id = ? ORDER BY created_at")
  .all(sourceId) as Array<{ kind: string; status: string; reason: string | null }>;
const suppressedOf = (parentId: string, childId: string) => dbModule.initDb()
  .prepare("SELECT suppressed FROM session_detachments WHERE parent_session_id = ? AND child_session_id = ?").pluck().get(parentId, childId) as number;
const queueItemsOf = (sessionId: string) => dbModule.initDb()
  .prepare("SELECT id, status FROM queue_items WHERE session_id = ? ORDER BY position").all(sessionId) as Array<{ id: string; status: string }>;
const queuedWakes = (sessionId: string) => dbModule.initDb()
  .prepare("SELECT COUNT(*) FROM queue_items WHERE session_id = ? AND status = 'pending'").pluck().get(sessionId) as number;

/** The parent is mid-turn; each child's completion is accepted behind that turn and waits. */
async function completionsQueuedBehindATurn(childCount: number) {
  const { engine, prompts, gates } = holdingEngine();
  const queue = new queueModule.SessionQueue();
  const context = makeContext(engine, queue);
  const parent = createParent("g5-live");
  const children = Array.from({ length: childCount }, (_, index) => completeChildAttempt(createChild(parent.id, `g5-live-${index}`).id));
  await postUserMessage(context, parent.id, "hold");
  await eventually(() => expect(gates).toHaveLength(1));
  await withRouteBackedFetch(context, {}, async () => {
    for (const child of children) {
      callbacks.notifyParentSession(child, { result: `report of ${child.id}` });
      await eventually(() => expect(deliveriesFrom(child.id)[0]?.status).toBe("accepted"));
    }
  });
  return { queue, context, parent, children, prompts, gates };
}

describe("G5: a queued wake reaching its turn (runQueuedTurn)", () => {
  it("does not start a turn for a wake whose only update is from a child detached after it was accepted", async () => {
    const { queue, parent, children, prompts, gates } = await completionsQueuedBehindATurn(1);
    const [child] = children as [typeof children[number]];
    expect(queuedWakes(parent.id)).toBe(1);

    detach(parent.id, child.id, "operator");
    gates[0]!();
    await eventually(() => expect(queue.isRunning(parent.sessionKey)).toBe(false));
    await settle();

    expect(prompts).toEqual(["hold"]);
    expect(deliveriesFrom(child.id)).toEqual([{ kind: "parent-completion", status: "dead_letter", reason: "detached" }]);
    expect(suppressedOf(parent.id, child.id)).toBe(1);
    expect(queueItemsOf(parent.id).every((item) => item.status === "completed")).toBe(true);
  });

  it("runs a batched wake that also carries an attached sibling's update", async () => {
    const { queue, parent, children, prompts, gates } = await completionsQueuedBehindATurn(2);
    expect(queuedWakes(parent.id)).toBe(1);
    const [detached, attached] = children as [typeof children[number], typeof children[number]];

    detach(parent.id, detached.id, "operator");
    gates[0]!();
    await eventually(() => {
      expect(queue.isRunning(parent.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(2);
    });

    expect(prompts[1]).toContain(attached.id);
    expect(deliveriesFrom(attached.id)).toEqual([{ kind: "parent-completion", status: "accepted", reason: null }]);
    expect(suppressedOf(parent.id, detached.id)).toBe(0);
  });

  it("drops a batched wake when every update on it is from a detached child", async () => {
    const { queue, parent, children, prompts, gates } = await completionsQueuedBehindATurn(2);
    expect(queuedWakes(parent.id)).toBe(1);

    for (const child of children) detach(parent.id, child.id, "operator");
    gates[0]!();
    await eventually(() => expect(queue.isRunning(parent.sessionKey)).toBe(false));
    await settle();

    expect(prompts).toEqual(["hold"]);
    for (const child of children) {
      expect(deliveriesFrom(child.id)).toEqual([{ kind: "parent-completion", status: "dead_letter", reason: "detached" }]);
      expect(suppressedOf(parent.id, child.id)).toBe(1);
    }
  });

  it("runs the wake once the child is re-attached", async () => {
    const { queue, parent, children, prompts, gates } = await completionsQueuedBehindATurn(1);
    const [child] = children as [typeof children[number]];
    detach(parent.id, child.id, "operator");
    (await import("../../sessions/detachments.js")).reattach(parent.id, child.id, "operator");

    gates[0]!();
    await eventually(() => {
      expect(queue.isRunning(parent.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(2);
    });
  });
});

describe("G5: boot replay of an accepted wake (staleQueuedWake)", () => {
  it("cancels the replayed row of a detached child's wake without starting a turn", async () => {
    const { engine, prompts } = holdingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    // The process that accepted the wake never ran it: the row is durable, the slot is not.
    const lost = { ...context, sessionManager: { ...context.sessionManager, getQueue: () => acceptWithoutExecuting() } } as unknown as ApiContext;
    const parent = createParent("g5-replay");
    const detached = completeChildAttempt(createChild(parent.id, "g5-replay-detached").id);
    const attached = completeChildAttempt(createChild(parent.id, "g5-replay-attached").id);
    await withRouteBackedFetch(lost, {}, async () => {
      callbacks.notifyParentSession(detached, { result: "done" });
      await eventually(() => expect(deliveriesFrom(detached.id)[0]?.status).toBe("accepted"));
    });
    // A wake from a sibling that is still attached sits on its own row (a different lane position).
    const solo = createParent("g5-replay-solo");
    const soloChild = completeChildAttempt(createChild(solo.id, "g5-replay-solo-child").id);
    await withRouteBackedFetch(lost, {}, async () => {
      callbacks.notifyParentSession(soloChild, { result: "done" });
      await eventually(() => expect(deliveriesFrom(soloChild.id)[0]?.status).toBe("accepted"));
    });
    expect(attached.id).toBeTruthy();
    detach(parent.id, detached.id, "operator");

    await withRouteBackedFetch(context, {}, async () => {
      resumePendingWebQueueItems(context);
      await eventually(() => expect(prompts).toHaveLength(1));
      await settle();
    });

    // The solo parent's wake replayed and ran; the detached child's did not.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(soloChild.id);
    expect(deliveriesFrom(detached.id)).toEqual([{ kind: "parent-completion", status: "dead_letter", reason: "detached" }]);
    expect(queueItemsOf(parent.id)).toEqual([expect.objectContaining({ status: "cancelled" })]);
    expect(registry.getSession(parent.id)?.status).not.toBe("running");
    expect(suppressedOf(parent.id, detached.id)).toBe(1);
  });
});
