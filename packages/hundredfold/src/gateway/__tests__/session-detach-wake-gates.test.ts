import { Readable } from "node:stream";
import { beforeEach, describe, expect, it } from "vitest";
import {
  api,
  callbacks,
  completeChildAttempt,
  createChild,
  createParent,
  dbModule,
  eventually,
  makeContext,
  makeEngine,
  queueModule,
  registry,
  resetCallbackState,
  workItems,
  type ApiContext,
} from "./helpers/callback-harness.js";
import { makeResponse, withRouteBackedFetch } from "./helpers/callback-requests.js";
import { detach, activeDetachments } from "../../sessions/detachments.js";
import { recordNewDelegateSession } from "../../work-items/employee-session-delegation.js";
import type { Engine, EngineRunOpts, Session } from "../../shared/types.js";
import { sweepLateralSends } from "../lateral-send-watch.js";
import { LATERAL_STALL_DELIVERY_KIND } from "../../sessions/lateral-notice-staleness.js";
import { CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER, TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE, ensureSessionCapability } from "../../mcp/identity.js";
import { flushHeldInterimReply } from "../../sessions/held-replies.js";
import { __resetCallbackRetrySweepForTest } from "../../sessions/callbacks.js";

/**
 * G1: every automatic update a session sends up to the session it reports to
 * passes the message route's callback branch, and a detached source is dead-lettered
 * there. One test per path, each through the entry point the gateway itself calls,
 * on the real route, queue and SQLite; only the engine is a stub. Each test also
 * runs the same entry for an attached sibling, so a path that never reached the
 * route cannot pass for a gated one.
 */

beforeEach(() => {
  resetCallbackState();
  dbModule.initDb().exec("DELETE FROM session_detachments");
});

function fixture() {
  const seenPrompts: string[] = [];
  const queue = new queueModule.SessionQueue();
  const context = makeContext(makeEngine(seenPrompts), queue);
  const parent = createParent("detach-gate");
  return { seenPrompts, queue, context, parent };
}

const notificationsOf = (sessionId: string) => registry.getMessages(sessionId).filter((message) => message.role === "notification");
const deliveriesFrom = (sourceId: string) => dbModule.initDb()
  .prepare("SELECT delivery_kind AS kind, status, last_error AS reason FROM callback_deliveries WHERE source_id = ? ORDER BY created_at")
  .all(sourceId) as Array<{ kind: string; status: string; reason: string | null }>;
const queuedFor = (sessionId: string) => dbModule.initDb().prepare("SELECT COUNT(*) FROM queue_items WHERE session_id = ?").pluck().get(sessionId) as number;
const suppressedOf = (parentId: string, childId: string) => dbModule.initDb()
  .prepare("SELECT suppressed FROM session_detachments WHERE parent_session_id = ? AND child_session_id = ?").pluck().get(parentId, childId) as number;

/** A silent period long enough for a wrongly delivered wake to have run its turn. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

/** What a gated path leaves behind: the delivery given up on as `detached`, nothing on the parent, one wake counted. */
function expectSuppressed(
  kind: string,
  parentId: string,
  childId: string,
  seenPrompts: string[],
  suppressed = 1,
) {
  expect(deliveriesFrom(childId)).toEqual([{ kind, status: "dead_letter", reason: "detached" }]);
  expect(notificationsOf(parentId)).toHaveLength(0);
  expect(queuedFor(parentId)).toBe(0);
  expect(seenPrompts).toHaveLength(0);
  expect(suppressedOf(parentId, childId)).toBe(suppressed);
}

describe("G1: end-of-turn relay (path 1)", () => {
  it("drops a detached child's relay and delivers an attached sibling's", async () => {
    const { seenPrompts, queue, context, parent } = fixture();
    const detached = completeChildAttempt(createChild(parent.id, "g1-p1-detached").id);
    const attached = completeChildAttempt(createChild(parent.id, "g1-p1-attached").id);
    detach(parent.id, detached.id, "operator");

    await withRouteBackedFetch(context, {}, async () => {
      callbacks.notifyParentSession(detached, { result: "all done" });
      await eventually(() => expect(deliveriesFrom(detached.id)).toHaveLength(1));
      await settle();
      expectSuppressed("parent-completion", parent.id, detached.id, seenPrompts);

      callbacks.notifyParentSession(attached, { result: "also done" });
      await eventually(() => {
        expect(queue.isRunning(parent.sessionKey)).toBe(false);
        expect(seenPrompts).toHaveLength(1);
      });
    });
    expect(deliveriesFrom(attached.id)).toEqual([{ kind: "parent-completion", status: "accepted", reason: null }]);
  });
});

describe("G1: relay from outside a gateway turn (path 2)", () => {
  it("drops a detached child's external-turn reply and delivers an attached sibling's", async () => {
    const { seenPrompts, queue, context, parent } = fixture();
    const detached = completeChildAttempt(createChild(parent.id, "g1-p2-detached").id);
    const attached = completeChildAttempt(createChild(parent.id, "g1-p2-attached").id);
    detach(parent.id, detached.id, "operator");

    await withRouteBackedFetch(context, {}, async () => {
      await callbacks.notifyParentOfExternalTurn(detached, "a reply the run never saw", "turn-1");
      await settle();
      expectSuppressed("parent-external-turn", parent.id, detached.id, seenPrompts);

      await callbacks.notifyParentOfExternalTurn(attached, "a reply the run never saw", "turn-1");
      await eventually(() => {
        expect(queue.isRunning(parent.sessionKey)).toBe(false);
        expect(seenPrompts).toHaveLength(1);
      });
    });
  });
});

describe("G1: held interim reply flush (path 3)", () => {
  it("drops a held reply of a detached child when it is released, and delivers an attached sibling's", async () => {
    const { seenPrompts, queue, context, parent } = fixture();
    const item = workItems.createWorkItem({ title: "Held work", status: "executing", source: "delegation" });
    const linked = (suffix: string) => {
      const child = createChild(parent.id, `g1-p3-${suffix}`);
      workItems.linkSession(item.id, child.id);
      return completeChildAttempt(child.id);
    };
    const detached = linked("detached");
    const attached = linked("attached");
    for (const child of [detached, attached]) {
      expect(registry.holdInterimReply(child.id, { text: "still working on it", workItemId: item.id, at: Date.now() }, 25)).toBe(true);
    }
    detach(parent.id, detached.id, "operator");

    await withRouteBackedFetch(context, {}, async () => {
      await expect(flushHeldInterimReply(detached.id)).resolves.toBe(true);
      await settle();
      expectSuppressed("parent-external-turn", parent.id, detached.id, seenPrompts);

      await expect(flushHeldInterimReply(attached.id)).resolves.toBe(true);
      await eventually(() => {
        expect(queue.isRunning(parent.sessionKey)).toBe(false);
        expect(seenPrompts).toHaveLength(1);
      });
    });
  });
});

describe("G1: usage-limit notices (paths 4 and 5)", () => {
  /**
   * A child whose recorded delegator is a session of its own, while its session parent is `parentId`. The
   * delegator is the reporting parent: it is who the usage-limit notices go to, so it is the one that detaches.
   */
  function twoParentChild(parentId: string, suffix: string) {
    const delegator = createChild(parentId, `${suffix}-delegator`);
    const item = workItems.createWorkItem({ title: `Work ${suffix}`, status: "executing", source: "delegation" });
    const child = createChild(parentId, `${suffix}-child`, { prompt: "rate limited work" });
    workItems.linkSession(item.id, child.id);
    recordNewDelegateSession(item.id, "worker", child.id, delegator.id);
    return { delegator, child: completeChildAttempt(child.id) };
  }

  /**
   * The notice goes to the reporting parent: the recorded delegator, not the session parent. Detaching the
   * delegator drops it, and the session parent hears nothing in its place; detaching only the session parent
   * leaves the delegator listening, so the notice still arrives.
   */
  async function expectNoticeFollowsTheReportingParent(
    notify: (child: Session) => void,
    kind: string,
  ) {
    const { seenPrompts, queue, context, parent } = fixture();
    const detached = twoParentChild(parent.id, `${kind}-detached`);
    const attached = twoParentChild(parent.id, `${kind}-attached`);
    detach(detached.delegator.id, detached.child.id, "operator");
    detach(parent.id, attached.child.id, "operator");

    await withRouteBackedFetch(context, {}, async () => {
      notify(detached.child);
      await eventually(() => expect(deliveriesFrom(detached.child.id)).toHaveLength(1));
      await settle();
      expectSuppressed(kind, detached.delegator.id, detached.child.id, seenPrompts);
      expect(notificationsOf(parent.id)).toHaveLength(0);

      notify(attached.child);
      await eventually(() => {
        expect(queue.isRunning(attached.delegator.sessionKey)).toBe(false);
        expect(notificationsOf(attached.delegator.id)).not.toHaveLength(0);
      });
    });
    expect(deliveriesFrom(attached.child.id)).toEqual([{ kind, status: "accepted", reason: null }]);
  }

  it("drops the rate-limited notice of a child its reporting parent detached from", async () => {
    await expectNoticeFollowsTheReportingParent((child) => callbacks.notifyRateLimited(child), "rate-limited");
  });

  it("drops the rate-limit-resumed notice of a child its reporting parent detached from", async () => {
    await expectNoticeFollowsTheReportingParent((child) => callbacks.notifyRateLimitResumed(child), "rate-limit-resumed");
  });
});

describe("G1: delegation-completion recovery at startup (path 6)", () => {
  function nudgedChild(parentId: string, suffix: string) {
    const item = workItems.createWorkItem({ title: `Recover ${suffix}`, status: "executing", source: "delegation" });
    const child = createChild(parentId, suffix, {
      transportMeta: {
        delegationCompletionTracked: true,
        delegationCompletionContract: { workItemId: item.id, state: "nudged" },
      },
    });
    workItems.linkSession(item.id, child.id);
    return completeChildAttempt(child.id);
  }

  it("drops the recovery notice of a detached child and delivers an attached sibling's", async () => {
    const { seenPrompts, queue, context, parent } = fixture();
    const detached = nudgedChild(parent.id, "g1-p6-detached");
    detach(parent.id, detached.id, "operator");

    await withRouteBackedFetch(context, {}, async () => {
      await expect(callbacks.recoverOrphanedDelegationCompletionClaims()).resolves.toBe(1);
      await settle();
      expectSuppressed("delegation-completion-recovery", parent.id, detached.id, seenPrompts);

      const attached = nudgedChild(parent.id, "g1-p6-attached");
      await expect(callbacks.recoverOrphanedDelegationCompletionClaims()).resolves.toBeGreaterThanOrEqual(1);
      await eventually(() => {
        expect(queue.isRunning(parent.sessionKey)).toBe(false);
        expect(seenPrompts).toHaveLength(1);
      });
      expect(deliveriesFrom(attached.id)).toEqual([{ kind: "delegation-completion-recovery", status: "accepted", reason: null }]);
    });
  });
});

describe("G1: retry and boot replay of a delivery claimed before the detach (path 7)", () => {
  it("dead-letters a pending row at replay when the detach landed after the claim", async () => {
    const { seenPrompts, context, parent } = fixture();
    const child = completeChildAttempt(createChild(parent.id, "g1-p7-child").id);

    await withRouteBackedFetch(context, { failBefore: 1 }, async (routeFetch) => {
      callbacks.notifyParentSession(child, { result: "done before the detach" });
      await eventually(() => expect(routeFetch).toHaveBeenCalledOnce());
      await eventually(() => expect(registry.listPendingSessionDeliveries()).toHaveLength(1));

      // The claimed row survives, un-accepted; the detach arrives before it is replayed.
      detach(parent.id, child.id, "operator");
      dbModule.initDb().prepare("UPDATE callback_deliveries SET next_attempt_at = last_attempt_at + 1").run();
      __resetCallbackRetrySweepForTest();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await callbacks.recoverPendingSessionDeliveries();
      await settle();
    });
    expectSuppressed("parent-completion", parent.id, child.id, seenPrompts);
    expect(registry.listPendingSessionDeliveries()).toHaveLength(0);
    expect(activeDetachments(parent.id)).toHaveLength(1);
  });
});

function toolHeaders(callerSessionId: string): Record<string, string> {
  return {
    [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
    [CALLER_SESSION_HEADER]: callerSessionId,
    [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(callerSessionId),
  };
}

async function post(context: ApiContext, sessionId: string, body: unknown, headers: Record<string, string> = {}) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST",
    url: `/api/sessions/${sessionId}/message`,
    headers: { host: "gateway.test", authorization: "Bearer test-token", "content-type": "application/json", ...headers },
  });
  const captured = makeResponse();
  await api.handleApiRequest(req as never, captured.res, context);
  return captured;
}

/** A context whose engine holds the turn started by the prompt "start" open until the test opens its gate; every other turn runs and ends. */
function contextHoldingTheStartTurn() {
  const seenPrompts: Array<{ prompt: string }> = [];
  const gates: Array<() => void> = [];
  const engine: Engine = {
    name: "stub",
    run: async (opts: EngineRunOpts) => {
      seenPrompts.push({ prompt: opts.prompt });
      if (opts.prompt === "start") await new Promise<void>((resolve) => gates.push(resolve));
      return { sessionId: `stub-${seenPrompts.length}`, result: `ok ${seenPrompts.length}` };
    },
  };
  const queue = new queueModule.SessionQueue();
  return { seenPrompts, gates, queue, context: makeContext(engine, queue) };
}

describe("G1: stall notice about the parent's own message to a detached child (path 8)", () => {
  /** `P` messages its child while the child is mid-turn; the message waits, and the sweep run 16 silent minutes on tells `P`. */
  async function stalledMessageTo(childSuffix: string, detachedChild: boolean) {
    const harness = contextHoldingTheStartTurn();
    const parent = createParent(`g1-p8-${childSuffix}`);
    const child = createChild(parent.id, `g1-p8-${childSuffix}`);
    await post(harness.context, child.id, { message: "start" });
    await eventually(() => expect(harness.gates).toHaveLength(1));
    const sent = await post(harness.context, child.id, { message: "please report" }, toolHeaders(parent.id));
    expect(sent.body.status).toBe("queued");
    const base = Date.now();
    dbModule.initDb().prepare("UPDATE queue_items SET created_at = ? WHERE id = ?").run(new Date(base - 60_000).toISOString(), sent.body.queueItemId);
    if (detachedChild) detach(parent.id, child.id, "operator");
    return { ...harness, parent, child, base, queueItemId: sent.body.queueItemId as string };
  }

  it("drops the stall notice for a detached child, and tells the sender when the child is attached", async () => {
    const attached = await stalledMessageTo("attached", false);
    await withRouteBackedFetch(attached.context, {}, async () => {
      expect(sweepLateralSends(attached.context, { now: attached.base + 16 * 60_000 }).reported).toEqual([attached.queueItemId]);
      await settle();
      await eventually(() => expect(attached.seenPrompts.filter((turn) => turn.prompt.includes("not been delivered after"))).toHaveLength(1));
    });
    attached.gates[0]();
    await eventually(() => expect(attached.queue.isRunning(attached.child.sessionKey)).toBe(false));

    const detached = await stalledMessageTo("detached", true);
    const turnsBefore = detached.seenPrompts.length;
    await withRouteBackedFetch(detached.context, {}, async () => {
      expect(sweepLateralSends(detached.context, { now: detached.base + 16 * 60_000 }).reported).toEqual([detached.queueItemId]);
      await eventually(() => expect(deliveriesFrom(detached.child.id)).toHaveLength(1));
      await settle();
    });
    expect(deliveriesFrom(detached.child.id)).toEqual([{ kind: LATERAL_STALL_DELIVERY_KIND, status: "dead_letter", reason: "detached" }]);
    expect(notificationsOf(detached.parent.id)).toHaveLength(0);
    expect(queuedFor(detached.parent.id)).toBe(0);
    expect(detached.seenPrompts).toHaveLength(turnsBefore);
    expect(suppressedOf(detached.parent.id, detached.child.id)).toBe(1);
    detached.gates[0]();
    await eventually(() => expect(detached.queue.isRunning(detached.child.sessionKey)).toBe(false));
  }, 20000);
});

describe("G1 leaves other deliveries from the same child alone", () => {
  it("still delivers a manager-visibility notice from a detached child to the same target", async () => {
    const { seenPrompts, queue, context, parent } = fixture();
    const child = completeChildAttempt(createChild(parent.id, "g1-mv-child").id);
    detach(parent.id, child.id, "operator");

    await withRouteBackedFetch(context, {}, async () => {
      callbacks.notifyManagerVisibility(parent.id, {
        manager: "boss", managerDisplay: "Boss", delegator: null, delegatorDisplay: "Lead", employee: "worker",
        employeeDisplay: "Worker", childSessionId: child.id, workItemId: "wi-visibility", title: "Skip-level work",
      });
      await eventually(() => {
        expect(queue.isRunning(parent.sessionKey)).toBe(false);
        expect(seenPrompts).toHaveLength(1);
      });
    });
    expect(deliveriesFrom(child.id)).toEqual([{ kind: "manager-visibility", status: "accepted", reason: null }]);
    expect(suppressedOf(parent.id, child.id)).toBe(0);
  });
});

describe("FR-015: a deliberate send_to_session is never gated", () => {
  const turnsAbout = (seenPrompts: string[], word: string) => seenPrompts.filter((prompt) => prompt.includes(word));

  it("queues and runs a message from a detached child and from a detached grandchild, and counts nothing suppressed", async () => {
    const { seenPrompts, queue, context, parent } = fixture();
    const child = createChild(parent.id, "fr15-child");
    const grandchild = createChild(child.id, "fr15-grandchild");
    detach(parent.id, child.id, "operator");

    const fromChild = await post(context, parent.id, { message: "word from the child" }, toolHeaders(child.id));
    expect(fromChild.status).toBe(200);
    expect(fromChild.body.status).not.toBe("not_delivered");
    await eventually(() => expect(turnsAbout(seenPrompts, "word from the child")).toHaveLength(1));
    await eventually(() => expect(queue.isRunning(parent.sessionKey)).toBe(false));

    const fromGrandchild = await post(context, parent.id, { message: "word from the grandchild" }, toolHeaders(grandchild.id));
    expect(fromGrandchild.status).toBe(200);
    expect(fromGrandchild.body.status).not.toBe("not_delivered");
    await eventually(() => expect(turnsAbout(seenPrompts, "word from the grandchild")).toHaveLength(1));

    expect(suppressedOf(parent.id, child.id)).toBe(0);
    expect(dbModule.initDb().prepare("SELECT COUNT(*) FROM callback_deliveries WHERE status = 'dead_letter'").pluck().get()).toBe(0);
  });
});

describe("B9: a sibling that is not detached from wakes the parent as before", () => {
  it("delivers the sibling's completion, once, while another sibling is detached and silent", async () => {
    const { seenPrompts, queue, context, parent } = fixture();
    const detached = completeChildAttempt(createChild(parent.id, "b9-detached").id);
    const sibling = completeChildAttempt(createChild(parent.id, "b9-sibling").id);
    detach(parent.id, detached.id, "operator");

    await withRouteBackedFetch(context, {}, async () => {
      callbacks.notifyParentSession(detached, { result: "from the detached child" });
      callbacks.notifyParentSession(sibling, { result: "from the sibling" });
      await eventually(() => {
        expect(queue.isRunning(parent.sessionKey)).toBe(false);
        expect(seenPrompts).toHaveLength(1);
      });
    });

    expect(seenPrompts[0]).toContain(sibling.id);
    expect(seenPrompts[0]).not.toContain(detached.id);
    expect(notificationsOf(parent.id)).toHaveLength(1);
    expect(deliveriesFrom(sibling.id)).toEqual([{ kind: "parent-completion", status: "accepted", reason: null }]);
    expect(deliveriesFrom(detached.id)).toEqual([{ kind: "parent-completion", status: "dead_letter", reason: "detached" }]);
    expect(suppressedOf(parent.id, detached.id)).toBe(1);
  });
});
