import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMentionHarness, mentionTestHome, sessionHeaders } from "./todo-mentions-harness.js";

/**
 * `notifyParent: false` on POST /api/sessions and POST /api/delegations, against the real
 * gateway API, registry, Todo store and outbox (temp HUNDREDFOLD_HOME). A turn is queued, never
 * run, except that every dispatch records whether the detachment already existed.
 */
mentionTestHome("hundredfold-detach-creation-");

/** For each turn the gateway dispatched: the child session, and whether its detachment was already written. */
const dispatched = vi.hoisted(() => [] as Array<{ sessionId: string; detachedAtDispatch: boolean; prompt: string }>);
vi.mock("../web-session-dispatch.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../web-session-dispatch.js")>();
  const { initDb } = await import("../../shared/db.js");
  return {
    ...actual,
    dispatchWebSessionRun: (...args: Parameters<typeof actual.dispatchWebSessionRun>) => {
      const sessionId = args[0].id;
      const row = initDb().prepare("SELECT 1 FROM session_detachments WHERE child_session_id = ? AND reattached_at IS NULL").get(sessionId);
      dispatched.push({ sessionId, detachedAtDispatch: row !== undefined, prompt: args[1] });
      return actual.dispatchWebSessionRun(...args);
    },
  };
});

/** Set to make the next landing in a live session fail after the route has begun it. */
const landing = vi.hoisted(() => ({ fail: false }));
vi.mock("../delegation-handoff.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../delegation-handoff.js")>();
  return {
    ...actual,
    landInLiveSession: (input: Parameters<typeof actual.landInLiveSession>[0]) => {
      if (landing.fail) {
        landing.fail = false;
        throw new Error("landing failed");
      }
      return actual.landInLiveSession(input);
    },
  };
});

const delivered = vi.hoisted(() => [] as string[]);
vi.mock("../../sessions/callbacks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/callbacks.js")>();
  return {
    ...actual,
    deliverClaimedSessionDelivery: async (id: string) => {
      delivered.push(id);
      return "accepted" as const;
    },
  };
});

let h: Awaited<ReturnType<typeof loadMentionHarness>>;
let db: import("better-sqlite3").Database;
let heartbeats: typeof import("../../heartbeats/store.js");
let detachments: typeof import("../../sessions/detachments.js");
let handoff: typeof import("../delegation-handoff.js");
let transitions: typeof import("../../work-items/transitions.js");

beforeAll(async () => {
  h = await loadMentionHarness();
  db = (await import("../../shared/db.js")).initDb();
  heartbeats = await import("../../heartbeats/store.js");
  detachments = await import("../../sessions/detachments.js");
  handoff = await import("../delegation-handoff.js");
  transitions = await import("../../work-items/transitions.js");
}, 60_000);

beforeEach(() => {
  dispatched.length = 0;
  delivered.length = 0;
  db.prepare("DELETE FROM session_detachments").run();
  db.prepare("DELETE FROM heartbeats").run();
});

const parentSession = () => h.employeeSession("org-root", "parent");
const rowsFor = (parentId: string) =>
  db.prepare("SELECT child_session_id AS c, created_by AS by, reattached_at AS r FROM session_detachments WHERE parent_session_id = ?").all(parentId) as Array<{ c: string; by: string; r: string | null }>;
const childWatches = (sessionId: string) => heartbeats.listHeartbeatsForSession(sessionId).filter((heartbeat) => heartbeat.purpose === "child-watch" && heartbeat.status === "armed");
const firstMessage = (sessionId: string) => h.registry.getMessages(sessionId).find((message) => message.role === "user")?.content ?? "";
const sessionCount = () => (db.prepare("SELECT COUNT(*) FROM sessions").pluck().get() as number);
const spawn = (body: Record<string, unknown>, headers: Record<string, string>) => h.call("POST", "/api/sessions", { prompt: "do the work", engine: "codex", ...body }, headers);
const delegateTask = (body: Record<string, unknown>, headers: Record<string, string>) => h.call("POST", "/api/delegations", { task: "do the work", employee: "alpha", ...body }, headers);

describe("POST /api/delegations with notifyParent: false", () => {
  it("detaches the delegator from the new delegate before its first turn is dispatched, and tells the delegate nobody is listening", async () => {
    const p = parentSession();
    const res = await delegateTask({ notifyParent: false }, sessionHeaders(p.id));

    expect(res).toMatchObject({ status: 201, body: { notifyParent: false } });
    const child = res.body.sessionId as string;
    expect(rowsFor(p.id)).toEqual([{ c: child, by: "creation", r: null }]);
    expect(detachments.detachedSourceFor(p.id, child)).toBeDefined();
    expect(dispatched).toEqual([{ sessionId: child, detachedAtDispatch: true, prompt: expect.stringContaining(handoff.DELEGATOR_NOT_LISTENING_NOTICE) }]);
    expect(firstMessage(child)).toContain(handoff.DELEGATOR_NOT_LISTENING_NOTICE);
    expect(firstMessage(child)).toContain("do the work");
  });

  it("arms no child-watch for a child created detached, and still arms one for a child that is not", async () => {
    const p = parentSession();
    await delegateTask({ notifyParent: false }, sessionHeaders(p.id));
    expect(childWatches(p.id)).toEqual([]);

    const attached = await delegateTask({}, sessionHeaders(p.id));
    expect(attached.status).toBe(201);
    expect(attached.body).not.toHaveProperty("notifyParent");
    expect(childWatches(p.id)).toHaveLength(1);
  });

  it("behaves as today for notifyParent true or omitted: no detachment, no notice", async () => {
    const p = parentSession();
    const [omitted, explicit] = await Promise.all([delegateTask({}, sessionHeaders(p.id)), delegateTask({ notifyParent: true }, sessionHeaders(p.id))]);

    expect([omitted.status, explicit.status]).toEqual([201, 201]);
    expect(rowsFor(p.id)).toEqual([]);
    expect(dispatched.every((entry) => !entry.detachedAtDispatch)).toBe(true);
    for (const res of [omitted, explicit]) expect(firstMessage(res.body.sessionId)).not.toContain(handoff.DELEGATOR_NOT_LISTENING_NOTICE);
  });

  it("rejects a non-boolean with 400 and creates nothing", async () => {
    const p = parentSession();
    const todosBefore = h.store.listWorkItems().length;
    const sessionsBefore = sessionCount();
    for (const notifyParent of ["false", 0, null, []]) {
      const res = await delegateTask({ notifyParent }, sessionHeaders(p.id));
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/notifyParent/);
    }
    expect(h.store.listWorkItems()).toHaveLength(todosBefore);
    expect(sessionCount()).toBe(sessionsBefore);
  });

  it("replays a keyed delegation with the same notifyParent: false in its body", async () => {
    const p = parentSession();
    const body = { notifyParent: false, idempotencyKey: "detach-replay" };
    const first = await delegateTask(body, sessionHeaders(p.id));
    const second = await delegateTask(body, sessionHeaders(p.id));
    expect(first).toMatchObject({ status: 201, body: { notifyParent: false } });
    expect(second).toMatchObject({ status: 200, body: { replayed: true, sessionId: first.body.sessionId, notifyParent: false } });
    expect(rowsFor(p.id)).toHaveLength(1);
  });

  it("records nothing when the delegation has no session to detach (the operator's own)", async () => {
    const res = await delegateTask({ notifyParent: false }, {});
    expect(res.status).toBe(201);
    expect(db.prepare("SELECT COUNT(*) FROM session_detachments").pluck().get()).toBe(0);
    expect(firstMessage(res.body.sessionId)).not.toContain(handoff.DELEGATOR_NOT_LISTENING_NOTICE);
  });

  describe("the refusal a detach would give", () => {
    /** `p` executes a Todo and hands one of its open child Todos to a delegate. */
    function planWithChildTodo() {
      const p = parentSession();
      const plan = h.store.createWorkItem({ title: "plan", source: "human", status: "executing", assignee: "org-root" });
      h.store.linkSession(plan.id, p.id, null, "execute");
      const step = h.store.createWorkItem({ title: "step", source: "human", parentId: plan.id, status: "backlog" });
      return { p, plan, step };
    }

    it("refuses with 409 naming the Todo, before any Todo, claim or session changes", async () => {
      const { p, step } = planWithChildTodo();
      const sessionsBefore = sessionCount();

      const res = await delegateTask({ workItemId: step.id, notifyParent: false }, sessionHeaders(p.id));

      expect(res.status).toBe(409);
      expect(res.body.blockingTodos).toEqual([step.id]);
      expect(res.body.error).toContain(step.id);
      expect(h.store.getWorkItem(step.id)).toMatchObject({ assignee: null, status: "backlog" });
      expect(h.claims.getWorkItemClaim(step.id)).toBeUndefined();
      expect(h.registry.listSessionsByWorkItem(step.id)).toEqual([]);
      expect(sessionCount()).toBe(sessionsBefore);
      expect(rowsFor(p.id)).toEqual([]);
      expect(dispatched).toEqual([]);
    });

    it("lets the same delegation through when the delegator is to be notified, and once the plan has left executing", async () => {
      const { p, plan, step } = planWithChildTodo();
      const attached = await delegateTask({ workItemId: step.id }, sessionHeaders(p.id));
      expect(attached.status).toBe(201);

      const other = h.store.createWorkItem({ title: "another step", source: "human", parentId: plan.id, status: "backlog" });
      expect((await delegateTask({ workItemId: other.id, notifyParent: false }, sessionHeaders(p.id))).status).toBe(409);
      transitions.transition(plan.id, "in_review", "operator");
      expect((await delegateTask({ workItemId: other.id, notifyParent: false }, sessionHeaders(p.id))).status).toBe(201);
    });

    it("refuses a delegation of an open child Todo into the live session already running it, and writes nothing", async () => {
      const { p, plan } = planWithChildTodo();
      const running = h.store.createWorkItem({ title: "running step", source: "human", parentId: plan.id, status: "executing", assignee: "worker" });
      const holder = h.executing(running.id);

      const res = await delegateTask({ workItemId: running.id, employee: "worker", notifyParent: false }, sessionHeaders(p.id));

      expect(res).toMatchObject({ status: 409, body: { blockingTodos: [running.id] } });
      expect(rowsFor(p.id)).toEqual([]);
      expect(h.deliveriesTo(holder.id, "todo-delegation")).toEqual([]);
    });

    it("refuses a delegation into a live session whose subtree runs one of the plan's open child Todos", async () => {
      const { p, plan } = planWithChildTodo();
      const other = h.store.createWorkItem({ title: "unrelated work", source: "human", assignee: "worker", status: "executing" });
      const holder = h.executing(other.id);
      const sub = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `sub:${crypto.randomUUID()}`, connector: "web", employee: "worker", parentSessionId: holder.id });
      const step = h.store.createWorkItem({ title: "open step", source: "human", parentId: plan.id, status: "executing", assignee: "worker" });
      h.store.linkSession(step.id, sub.id, null, "execute");

      const res = await delegateTask({ workItemId: other.id, employee: "worker", notifyParent: false }, sessionHeaders(p.id));

      expect(res).toMatchObject({ status: 409, body: { blockingTodos: [step.id] } });
      expect(rowsFor(p.id)).toEqual([]);
      expect(h.deliveriesTo(holder.id, "todo-delegation")).toEqual([]);
    });

    it("does not refuse a delegation of a Todo that is nobody's child Todo", async () => {
      const p = parentSession();
      const plan = h.store.createWorkItem({ title: "plan", source: "human", status: "executing", assignee: "org-root" });
      h.store.linkSession(plan.id, p.id, null, "execute");
      const unrelated = h.store.createWorkItem({ title: "unrelated", source: "human", status: "backlog" });
      expect((await delegateTask({ workItemId: unrelated.id, notifyParent: false }, sessionHeaders(p.id))).status).toBe(201);
    });
  });

  describe("a delegation that lands in a live session", () => {
    it("detaches the delegator from that session, with a brief that says nobody is listening, and arms no child-watch", async () => {
      const p = parentSession();
      const item = h.store.createWorkItem({ title: "more for the worker", assignee: "worker", status: "executing" });
      const holder = h.executing(item.id);

      const res = await delegateTask({ workItemId: item.id, employee: "worker", notifyParent: false }, sessionHeaders(p.id));

      expect(res).toMatchObject({ status: 200, body: { sessionId: holder.id, reused: true, notifyParent: false } });
      expect(rowsFor(p.id)).toEqual([{ c: holder.id, by: "creation", r: null }]);
      const [{ payload }] = db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'todo-delegation'").all(holder.id) as Array<{ payload: string }>;
      const message = (JSON.parse(payload) as { message: string }).message;
      expect(message).toContain(handoff.DELEGATOR_NOT_LISTENING_NOTICE);
      expect(message).not.toContain("your report goes to whoever delegated it");
      expect(childWatches(p.id)).toEqual([]);
      // Once the turn that runs the brief starts, the delegator is the one the session reports to, and its updates are dropped.
      expect(detachments.detachedSourceFor(p.id, h.runBriefTurn(holder.id).id)).toBeDefined();
    });

    it("keeps the usual brief and the child-watch for a delegation that is not detached", async () => {
      const p = parentSession();
      const item = h.store.createWorkItem({ title: "more for the worker", assignee: "worker", status: "executing" });
      const holder = h.executing(item.id);

      const res = await delegateTask({ workItemId: item.id, employee: "worker" }, sessionHeaders(p.id));

      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty("notifyParent");
      expect(rowsFor(p.id)).toEqual([]);
      const [{ payload }] = db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'todo-delegation'").all(holder.id) as Array<{ payload: string }>;
      expect((JSON.parse(payload) as { message: string }).message).toContain("your report goes to whoever delegated it");
      expect(childWatches(p.id)).toHaveLength(1);
    });

    it("leaves no detachment behind when the landing fails", async () => {
      const p = parentSession();
      const item = h.store.createWorkItem({ title: "more for the worker", assignee: "worker", status: "executing" });
      h.executing(item.id);
      landing.fail = true;
      const res = await delegateTask({ workItemId: item.id, employee: "worker", notifyParent: false }, sessionHeaders(p.id));
      expect(res.status).toBe(500);
      expect(rowsFor(p.id)).toEqual([]);
    });
  });
});

describe("POST /api/sessions with notifyParent: false", () => {
  it("detaches the parent from the new session before its first turn is dispatched, and tells it nobody is listening", async () => {
    const p = parentSession();
    const res = await spawn({ notifyParent: false }, sessionHeaders(p.id));

    expect(res).toMatchObject({ status: 201, body: { notifyParent: false } });
    const child = res.body.id as string;
    expect(rowsFor(p.id)).toEqual([{ c: child, by: "creation", r: null }]);
    expect(dispatched).toEqual([{ sessionId: child, detachedAtDispatch: true, prompt: expect.stringContaining(handoff.SPAWNER_NOT_LISTENING_NOTICE) }]);
    expect(firstMessage(child)).toContain(handoff.SPAWNER_NOT_LISTENING_NOTICE);
    expect(firstMessage(child)).toContain("do the work");
    expect(childWatches(p.id)).toEqual([]);
  });

  it("behaves as today for notifyParent true or omitted, and arms the child-watch", async () => {
    const p = parentSession();
    const omitted = await spawn({}, sessionHeaders(p.id));
    const explicit = await spawn({ notifyParent: true }, sessionHeaders(p.id));

    expect([omitted.status, explicit.status]).toEqual([201, 201]);
    expect(omitted.body).not.toHaveProperty("notifyParent");
    expect(rowsFor(p.id)).toEqual([]);
    expect(firstMessage(omitted.body.id)).toBe("do the work");
    expect(childWatches(p.id)).toHaveLength(1);
  });

  it("rejects a non-boolean with 400 and creates no session", async () => {
    const p = parentSession();
    const before = sessionCount();
    for (const notifyParent of ["false", 0, null, {}]) {
      const res = await spawn({ notifyParent }, sessionHeaders(p.id));
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/notifyParent/);
    }
    expect(sessionCount()).toBe(before);
  });

  it("records nothing for a spawn with no parent to detach from", async () => {
    const res = await spawn({ notifyParent: false }, {});
    expect(res.status).toBe(201);
    expect(db.prepare("SELECT COUNT(*) FROM session_detachments").pluck().get()).toBe(0);
    expect(firstMessage(res.body.id)).toBe("do the work");
  });

  it("a detached child's later report does not wake the parent, and a re-attach restores it", async () => {
    const p = parentSession();
    const res = await spawn({ notifyParent: false }, sessionHeaders(p.id));
    const child = res.body.id as string;

    expect(detachments.detachedSourceFor(p.id, child)).toBeDefined();
    const back = await h.call("POST", `/api/sessions/${p.id}/reattach`, { childSessionId: child }, sessionHeaders(p.id));
    expect(back).toMatchObject({ status: 200, body: { reattached: true } });
    expect(detachments.detachedSourceFor(p.id, child)).toBeUndefined();
  });
});

describe("notifyParent: false names only the caller as the parent", () => {
  it("refuses a session that names another session as the parent, on a spawn and on a delegation, and creates nothing", async () => {
    const attacker = parentSession();
    const victim = parentSession();
    const sessionsBefore = sessionCount();
    const todosBefore = h.store.listWorkItems().length;

    const spawned = await spawn({ notifyParent: false, parentSessionId: victim.id }, sessionHeaders(attacker.id));
    const delegated = await delegateTask({ notifyParent: false, parentSessionId: victim.id }, sessionHeaders(attacker.id));

    expect([spawned.status, delegated.status]).toEqual([403, 403]);
    expect(spawned.body.error).toMatch(/only the session itself, or the operator, can detach/);
    expect(sessionCount()).toBe(sessionsBefore);
    expect(h.store.listWorkItems()).toHaveLength(todosBefore);
    expect(rowsFor(victim.id)).toEqual([]);
    expect(dispatched).toEqual([]);
  });

  it("still lets a session name another parent without the flag, itself as the parent with it, and the operator any parent", async () => {
    const caller = parentSession();
    const other = parentSession();
    expect((await spawn({ parentSessionId: other.id }, sessionHeaders(caller.id))).status).toBe(201);
    expect((await spawn({ notifyParent: false, parentSessionId: caller.id }, sessionHeaders(caller.id))).status).toBe(201);
    expect((await delegateTask({ notifyParent: false, parentSessionId: caller.id }, sessionHeaders(caller.id))).status).toBe(201);
    const byOperator = await spawn({ notifyParent: false, parentSessionId: other.id }, {});
    expect(byOperator.status).toBe(201);
    expect(rowsFor(other.id)).toEqual([{ c: byOperator.body.id, by: "creation", r: null }]);
  });
});

describe("a landing into a session the delegator is already detached from", () => {
  const briefOf = (sessionId: string) => {
    const [{ payload }] = db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'todo-delegation' ORDER BY created_at DESC").all(sessionId) as Array<{ payload: string }>;
    return (JSON.parse(payload) as { message: string }).message;
  };

  it("reports the stored detachment, tells the delegate nobody is listening and does not re-attach, though the call named no flag", async () => {
    const p = parentSession();
    const item = h.store.createWorkItem({ title: "more for the worker", assignee: "worker", status: "executing" });
    const holder = h.executing(item.id);
    expect((await delegateTask({ workItemId: item.id, employee: "worker", notifyParent: false }, sessionHeaders(p.id))).status).toBe(200);
    db.prepare("DELETE FROM heartbeats").run();

    for (const flag of [{}, { notifyParent: true }]) {
      const res = await delegateTask({ workItemId: item.id, employee: "worker", ...flag }, sessionHeaders(p.id));

      expect(res).toMatchObject({ status: 200, body: { sessionId: holder.id, reused: true, notifyParent: false } });
      expect(rowsFor(p.id)).toEqual([{ c: holder.id, by: "creation", r: null }]);
      expect(briefOf(holder.id)).toContain(handoff.DELEGATOR_NOT_LISTENING_NOTICE);
      expect(briefOf(holder.id)).not.toContain("your report goes to whoever delegated it");
      expect(childWatches(p.id)).toEqual([]);
    }
    expect(detachments.detachedSourceFor(p.id, h.runBriefTurn(holder.id).id)).toBeDefined();
  });

  it("runs the Todo refusal on it, flag or not, and writes nothing", async () => {
    const p = parentSession();
    const plan = h.store.createWorkItem({ title: "plan", source: "human", status: "executing", assignee: "org-root" });
    h.store.linkSession(plan.id, p.id, null, "execute");
    const step = h.store.createWorkItem({ title: "step", source: "human", parentId: plan.id, status: "executing", assignee: "worker" });
    const holder = h.executing(step.id);
    // Detached while nothing of the plan's ran in it; the plan's step has been handed to it since.
    detachments.detach(p.id, holder.id, "operator");
    const briefsBefore = h.deliveriesTo(holder.id, "todo-delegation").length;

    const res = await delegateTask({ workItemId: step.id, employee: "worker" }, sessionHeaders(p.id));

    expect(res).toMatchObject({ status: 409, body: { blockingTodos: [step.id] } });
    // The caller never asked to detach: it is told to re-attach to that session, not to move its own Todo.
    expect(res.body.error).toContain(`you are detached from session ${holder.id}`);
    expect(res.body.error).toContain(`stop_session { sessionId: "${holder.id}", detach: false }`);
    expect(res.body.error).not.toMatch(/move your Todo/);
    expect(h.deliveriesTo(holder.id, "todo-delegation")).toHaveLength(briefsBefore);
    expect(rowsFor(p.id)).toEqual([{ c: holder.id, by: "operator", r: null }]);

    // Asked with the flag, it is the detach refusal, word for word.
    const flagged = await delegateTask({ workItemId: step.id, employee: "worker", notifyParent: false }, sessionHeaders(p.id));
    expect(flagged).toMatchObject({ status: 409, body: { blockingTodos: [step.id] } });
    expect(flagged.body.error).toMatch(/^Not detached: this session's own Todo waits on .*move your Todo out of executing and blocked first\.$/);
    expect(h.deliveriesTo(holder.id, "todo-delegation")).toHaveLength(briefsBefore);
  });

  it("an explicit re-attach is what ends it: the next landing is a plain one", async () => {
    const p = parentSession();
    const item = h.store.createWorkItem({ title: "more for the worker", assignee: "worker", status: "executing" });
    const holder = h.executing(item.id);
    detachments.detach(p.id, holder.id, "operator");
    detachments.reattach(p.id, holder.id, "operator");

    const res = await delegateTask({ workItemId: item.id, employee: "worker" }, sessionHeaders(p.id));

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("notifyParent");
    expect(briefOf(holder.id)).toContain("your report goes to whoever delegated it");
    expect(childWatches(p.id)).toHaveLength(1);
  });
});

describe("a replayed delegation", () => {
  it("echoes the stored detachment, never the retry's flag", async () => {
    const p = parentSession();
    const detachedFirst = await delegateTask({ notifyParent: false, idempotencyKey: "replay-stored-off" }, sessionHeaders(p.id));
    const attachedFirst = await delegateTask({ idempotencyKey: "replay-stored-on" }, sessionHeaders(p.id));

    const offRetry = await delegateTask({ idempotencyKey: "replay-stored-off" }, sessionHeaders(p.id));
    const onRetry = await delegateTask({ notifyParent: false, idempotencyKey: "replay-stored-on" }, sessionHeaders(p.id));

    expect(offRetry).toMatchObject({ status: 200, body: { replayed: true, sessionId: detachedFirst.body.sessionId, notifyParent: false } });
    expect(onRetry).toMatchObject({ status: 200, body: { replayed: true, sessionId: attachedFirst.body.sessionId } });
    expect(onRetry.body).not.toHaveProperty("notifyParent");
    expect(rowsFor(p.id)).toEqual([{ c: detachedFirst.body.sessionId, by: "creation", r: null }]);
  });

  it("echoes the stored detachment of a delegation that landed in a live session", async () => {
    const p = parentSession();
    const item = h.store.createWorkItem({ title: "more for the worker", assignee: "worker", status: "executing" });
    h.executing(item.id);
    const first = await delegateTask({ workItemId: item.id, employee: "worker", notifyParent: false, idempotencyKey: "replay-landed" }, sessionHeaders(p.id));
    const retry = await delegateTask({ workItemId: item.id, employee: "worker", idempotencyKey: "replay-landed" }, sessionHeaders(p.id));

    expect(first.status).toBe(200);
    expect(retry).toMatchObject({ status: 200, body: { replayed: true, reused: true, notifyParent: false } });
  });

  it("refuses a flag the caller may not use before it answers the replay", async () => {
    const caller = parentSession();
    const other = parentSession();
    const first = await delegateTask({ parentSessionId: other.id, idempotencyKey: "replay-refused" }, sessionHeaders(caller.id));
    expect(first.status).toBe(201);

    const retry = await delegateTask({ notifyParent: false, parentSessionId: other.id, idempotencyKey: "replay-refused" }, sessionHeaders(caller.id));
    const malformed = await delegateTask({ notifyParent: "false", idempotencyKey: "replay-refused" }, sessionHeaders(caller.id));

    expect(retry.status).toBe(403);
    expect(retry.body.error).toMatch(/only the session itself, or the operator, can detach/);
    expect(malformed.status).toBe(400);
    expect(rowsFor(other.id)).toEqual([]);
  });
});
