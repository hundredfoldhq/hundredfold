import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import type Database from "better-sqlite3";
import { ensureSessionCapability, TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE } from "../../mcp/identity.js";

/**
 * POST /api/sessions/:id/detach and /reattach, and the session read that reports them,
 * against the REAL gateway API, registry, Todo store and outbox (temp HUNDREDFOLD_HOME).
 * Callers are real: the operator by the gateway token, a session by its capability header.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-detach-routes-"));

type Api = typeof import("../api.js");
type Registry = typeof import("../../sessions/registry.js");
type Detachments = typeof import("../../sessions/detachments.js");
type WorkItems = typeof import("../../work-items/store.js");
type Watch = typeof import("../../heartbeats/child-watch.js");
type Transitions = typeof import("../../work-items/transitions.js");
type HeartbeatStore = typeof import("../../heartbeats/store.js");

let api: Api;
let registry: Registry;
let detachments: Detachments;
let workItems: WorkItems;
let watch: Watch;
let transitions: Transitions;
let heartbeats: HeartbeatStore;
let db: Database.Database;

function makeRes() {
  const chunks: Buffer[] = [];
  const cap = {
    status: 0,
    res: {
      writeHead(status: number) {
        cap.status = status;
        return cap.res;
      },
      setHeader() {},
      end(chunk?: string | Buffer) {
        if (chunk) chunks.push(Buffer.from(chunk));
      },
      write(chunk: string | Buffer) {
        chunks.push(Buffer.from(chunk));
        return true;
      },
      headersSent: false,
    } as unknown as ServerResponse,
    get text() {
      return Buffer.concat(chunks).toString("utf-8");
    },
  };
  return cap;
}

const emitted: Array<{ event: string; payload: unknown }> = [];
const queueStub = {
  enqueue: async () => {}, clearCancelled: () => {}, clearQueue: () => {}, pauseQueue: () => {}, resumeQueue: () => {},
  holdForCallbackDrain: () => {}, releaseCallbackDrain: () => {}, hasInFlightItem: () => false, getPendingCount: () => 0,
  getRowlessWaitingCount: () => 0, getTransportState: (_key: string, status: string) => status,
};
const engineStub = { name: "stub", run: async () => ({ result: "ok" }), isAlive: () => false, isTurnRunning: () => false, kill: () => {}, killAll: () => {} };
const apiCtx = {
  getConfig: () => ({ gateway: {}, engines: { default: "claude" }, sessions: {} }),
  connectors: new Map(),
  startTime: Date.now(),
  gatewayAuthToken: "test-token",
  emit: (event: string, payload: unknown) => { emitted.push({ event, payload }); },
  sessionManager: {
    getEngines: () => new Map([["claude", engineStub]]),
    getEngine: () => engineStub,
    getQueue: () => queueStub,
  },
} as unknown as import("../api.js").ApiContext;

async function request(
  method: string,
  pathAndQuery: string,
  opts: { headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const raw = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  const req = Object.assign(Readable.from(raw ? [Buffer.from(raw)] : []), {
    method,
    url: pathAndQuery,
    headers: {
      host: "gateway.test",
      ...(raw ? { "content-type": "application/json" } : {}),
      ...Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
    },
  });
  const cap = makeRes();
  await api.handleApiRequest(req as unknown as Parameters<Api["handleApiRequest"]>[0], cap.res, apiCtx);
  let body: any = cap.text;
  try {
    body = JSON.parse(cap.text);
  } catch { /* non-JSON body */ }
  return { status: cap.status, body };
}

const operator = { authorization: "Bearer test-token" };
const asSession = (sessionId: string): Record<string, string> => ({
  [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
  "x-hundredfold-caller-session": sessionId,
  "x-hundredfold-session-capability": ensureSessionCapability(sessionId)!,
});

const detach = (id: string, body: unknown, headers: Record<string, string> = operator) =>
  request("POST", `/api/sessions/${id}/detach`, { headers, body });
const reattach = (id: string, body: unknown, headers: Record<string, string> = operator) =>
  request("POST", `/api/sessions/${id}/reattach`, { headers, body });

beforeAll(async () => {
  api = await import("../api.js");
  registry = await import("../../sessions/registry.js");
  detachments = await import("../../sessions/detachments.js");
  workItems = await import("../../work-items/store.js");
  watch = await import("../../heartbeats/child-watch.js");
  transitions = await import("../../work-items/transitions.js");
  heartbeats = await import("../../heartbeats/store.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);

afterAll(() => {
  db.close();
});

beforeEach(() => {
  emitted.length = 0;
  db.prepare("DELETE FROM session_detachments").run();
  db.prepare("DELETE FROM heartbeats").run();
});

let seq = 0;
function session(parentSessionId?: string, extra: { employee?: string; running?: boolean } = {}): string {
  const created = registry.createSession({
    engine: "claude", source: "web", sourceRef: `dr-${++seq}`, parentSessionId, ...(extra.employee ? { employee: extra.employee } : {}),
  });
  if (extra.running) registry.updateSession(created.id, { status: "running" } as never);
  return created.id;
}

const rows = () => db.prepare("SELECT parent_session_id AS p, child_session_id AS c, reattached_at AS r FROM session_detachments").all() as Array<{ p: string; c: string; r: string | null }>;

describe("who may detach", () => {
  it("lets the operator and the session itself, and records who", async () => {
    const p = session();
    const [c1, c2] = [session(p), session(p)];
    const byOperator = await detach(p, { childSessionId: c1 });
    expect(byOperator.status).toBe(200);
    const bySelf = await detach(p, { childSessionId: c2 }, asSession(p));
    expect(bySelf.status).toBe(200);
    const created = db.prepare("SELECT child_session_id AS c, created_by AS by FROM session_detachments ORDER BY created_at").all();
    expect(created).toEqual(expect.arrayContaining([{ c: c1, by: "operator" }, { c: c2, by: `session:${p}` }]));
  });

  it.each([
    ["the child itself", (_p: string, c: string) => c],
    ["a grandparent", (p: string) => registry.getSession(p)!.parentSessionId!],
    ["an unrelated session", () => session()],
  ])("refuses %s with 403 and writes nothing, on detach and on reattach", async (_name, who) => {
    const grandparent = session();
    const p = session(grandparent);
    const c = session(p);
    detachments.detach(p, c, "operator");
    const before = rows();
    const caller = who(p, c);
    const detachRes = await detach(p, { childSessionId: c }, asSession(caller));
    expect(detachRes.status).toBe(403);
    const detachAll = await detach(p, {}, asSession(caller));
    expect(detachAll.status).toBe(403);
    const reattachRes = await reattach(p, { childSessionId: c }, asSession(caller));
    expect(reattachRes.status).toBe(403);
    expect(rows()).toEqual(before);
    expect(detachments.hasActiveDetachments(p)).toBe(true);
  });

  it("refuses a tool call that lost its caller identity", async () => {
    const p = session();
    session(p);
    const res = await detach(p, {}, { [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE, ...operator });
    expect(res.status).toBe(403);
    expect(rows()).toEqual([]);
  });

  it("answers 404 for an unknown session, to the operator and to a session alike", async () => {
    const caller = session();
    expect((await detach("no-such-session", {})).status).toBe(404);
    expect((await reattach("no-such-session", { childSessionId: "x" })).status).toBe(404);
    expect((await detach("no-such-session", {}, asSession(caller))).status).toBe(404);
    expect((await reattach("no-such-session", { childSessionId: "x" }, asSession(caller))).status).toBe(404);
  });
});

describe("which children", () => {
  it("refuses a session outside the caller's reporting tree, or unknown, with 404", async () => {
    const p = session();
    const stranger = session();
    expect((await detach(p, { childSessionId: stranger }, asSession(p))).status).toBe(404);
    expect((await detach(p, { childSessionId: "no-such-session" })).status).toBe(404);
    expect((await reattach(p, { childSessionId: stranger })).status).toBe(404);
    expect(rows()).toEqual([]);
  });

  it("takes a grandchild, which reaches the parent through its own parent", async () => {
    const p = session();
    const g = session(session(p));
    expect((await detach(p, { childSessionId: g })).status).toBe(200);
    expect(detachments.detachedSourceFor(p, g)).toBeDefined();
  });

  it("rejects a non-string childSessionId and a non-object body", async () => {
    const p = session();
    expect((await detach(p, { childSessionId: 5 })).status).toBe(400);
    expect((await request("POST", `/api/sessions/${p}/detach`, { headers: operator, body: "[]" as never })).status).toBe(400);
    expect((await reattach(p, {})).status).toBe(400);
  });

  it("detach-all takes every current direct child, and a child spawned afterwards stays attached", async () => {
    const p = session();
    const children = [session(p), session(p), session(p)];
    const res = await detach(p, {}, asSession(p));
    expect(res.status).toBe(200);
    expect(res.body.detached.map((entry: { childSessionId: string }) => entry.childSessionId).sort()).toEqual([...children].sort());
    const later = session(p);
    expect(detachments.detachedSourceFor(p, later)).toBeUndefined();
    expect(detachments.detachedSourceFor(p, children[0]!)).toBeDefined();
    // Naming the session itself means the same as naming nobody.
    const again = await detach(p, { childSessionId: p });
    expect(again.body.detached).toHaveLength(4);
  });

  it("detach-all with no children is a 200 with nothing detached", async () => {
    const p = session();
    const res = await detach(p, {});
    expect(res).toMatchObject({ status: 200, body: { detached: [], withdrawnQueueItems: 0, heartbeat: "none" } });
  });

  it("is idempotent: a repeat says alreadyDetached and changes nothing", async () => {
    const p = session();
    const c = session(p);
    const first = await detach(p, { childSessionId: c });
    const second = await detach(p, { childSessionId: c }, asSession(p));
    expect(first.body.detached[0]).toMatchObject({ childSessionId: c, alreadyDetached: false });
    expect(second.body.detached[0]).toMatchObject({ childSessionId: c, alreadyDetached: true, createdAt: first.body.detached[0].createdAt });
    expect(rows()).toHaveLength(1);
  });
});

describe("the refusal when the caller's own Todo waits on the subtree", () => {
  /** P executes a Todo whose child Todo is executed by `c`. */
  function waiting(status: "executing" | "blocked", p: string, c: string, employee = "boss") {
    const parentTodo = workItems.createWorkItem({ title: "plan", source: "human", status: "executing", assignee: employee });
    workItems.linkSession(parentTodo.id, p, null, "execute");
    if (status === "blocked") transitions.transition(parentTodo.id, "blocked", "operator", { blockKind: "needs_input", manual: true, human: true } as never);
    const childTodo = workItems.createWorkItem({ title: "step", source: "human", parentId: parentTodo.id, status: "executing", assignee: "worker" });
    workItems.linkSession(childTodo.id, c, null, "execute");
    return { parentTodo, childTodo };
  }

  it("refuses with 409 naming the Todo, and writes nothing, while a child Todo of an executing Todo is open", async () => {
    const p = session(undefined, { employee: "boss" });
    const c = session(p, { employee: "worker" });
    const { childTodo } = waiting("executing", p, c);
    const res = await detach(p, { childSessionId: c }, asSession(p));
    expect(res.status).toBe(409);
    expect(res.body.blockingTodos).toEqual([childTodo.id]);
    expect(res.body.error).toContain(childTodo.id);
    expect(rows()).toEqual([]);
  });

  it("refuses detach-all as a whole when any one child blocks, so a child that would be fine is not detached either", async () => {
    const p = session(undefined, { employee: "boss" });
    const blocker = session(p, { employee: "worker" });
    const fine = session(p);
    const { childTodo } = waiting("executing", p, blocker);
    const res = await detach(p, {}, asSession(p));
    expect(res).toMatchObject({ status: 409, body: { blockingTodos: [childTodo.id] } });
    expect(rows()).toEqual([]);
    expect(detachments.detachedSourceFor(p, fine)).toBeUndefined();
    // The same call for just the child that does not block goes through.
    expect((await detach(p, { childSessionId: fine })).status).toBe(200);
  });

  it("refuses for a Todo its employee holds blocked, whose owner session is the caller", async () => {
    const p = session(undefined, { employee: "boss" });
    const c = session(p, { employee: "worker" });
    const { childTodo, parentTodo } = waiting("blocked", p, c);
    expect(workItems.getWorkItem(parentTodo.id)!.status).toBe("blocked");
    const res = await detach(p, { childSessionId: c });
    expect(res).toMatchObject({ status: 409, body: { blockingTodos: [childTodo.id] } });
  });

  it("lets it through once the child Todo has closed, or the Todo has left executing", async () => {
    const p = session(undefined, { employee: "boss" });
    const [c1, c2] = [session(p, { employee: "worker" }), session(p, { employee: "worker" })];
    const first = waiting("executing", p, c1);
    transitions.transition(first.childTodo.id, "done", "operator");
    expect((await detach(p, { childSessionId: c1 })).status).toBe(200);

    const second = waiting("executing", p, c2);
    expect((await detach(p, { childSessionId: c2 })).status).toBe(409);
    transitions.transition(second.parentTodo.id, "in_review", "operator");
    expect((await detach(p, { childSessionId: c2 })).status).toBe(200);
  });

  it("does not refuse for a blocked Todo that its employee holds through a different session", async () => {
    const caller = session(undefined, { employee: "boss" });
    const owner = session(undefined, { employee: "boss" });
    const c = session(caller, { employee: "worker" });
    const { parentTodo } = waiting("blocked", owner, c);
    expect(workItems.getWorkItem(parentTodo.id)!.status).toBe("blocked");
    expect((await detach(caller, { childSessionId: c })).status).toBe(200);
  });

  it("does not refuse for an executing Todo the caller was only consulted on", async () => {
    const p = session(undefined, { employee: "boss" });
    const c = session(p, { employee: "worker" });
    const parentTodo = workItems.createWorkItem({ title: "plan", source: "human", status: "executing", assignee: "boss" });
    workItems.linkSession(parentTodo.id, p, null, "consult");
    const childTodo = workItems.createWorkItem({ title: "step", source: "human", parentId: parentTodo.id, status: "executing", assignee: "worker" });
    workItems.linkSession(childTodo.id, c, null, "execute");
    expect((await detach(p, { childSessionId: c })).status).toBe(200);
  });

  it("does not refuse for a child Todo nobody in the subtree executes, nor for work the parent runs itself", async () => {
    const p = session(undefined, { employee: "boss" });
    const c = session(p, { employee: "worker" });
    const parentTodo = workItems.createWorkItem({ title: "plan", source: "human", status: "executing", assignee: "boss" });
    workItems.linkSession(parentTodo.id, p, null, "execute");
    workItems.createWorkItem({ title: "own", source: "human", parentId: parentTodo.id, status: "executing", assignee: "boss" });
    expect((await detach(p, { childSessionId: c })).status).toBe(200);
  });

  it("does not refuse a repeat detach whose children were detached while they were allowed", async () => {
    const p = session(undefined, { employee: "boss" });
    const c = session(p, { employee: "worker" });
    expect((await detach(p, { childSessionId: c })).status).toBe(200);
    waiting("executing", p, c);
    expect((await detach(p, { childSessionId: c })).body.detached[0].alreadyDetached).toBe(true);
  });
});

describe("what a detach does besides recording it", () => {
  function queuedWake(target: string, source: string, kind = "parent-completion") {
    const { delivery } = registry.claimSessionDelivery({
      targetSessionId: target, sourceKind: "session", sourceId: source, sourceAttempt: `w-${++seq}`, sourceOutcome: "completed",
      sourceVersion: 1, deliveryKind: kind, payload: { message: "report", displayMessage: "report" },
    });
    return registry.acceptSessionDelivery(delivery.id, target, `key-${target}`).delivery;
  }
  const queueStatus = (id: string | null | undefined) => db.prepare("SELECT status FROM queue_items WHERE id = ?").pluck().get(id);

  it("withdraws the parent's not-started wakes from the detached child and says how many", async () => {
    const p = session();
    const c = session(p);
    const wake = queuedWake(p, c);
    const res = await detach(p, { childSessionId: c });
    expect(res.body.withdrawnQueueItems).toBe(1);
    expect(queueStatus(wake.queueItemId)).toBe("cancelled");
    expect(db.prepare("SELECT status, last_error AS error FROM callback_deliveries WHERE id = ?").get(wake.id))
      .toEqual({ status: "dead_letter", error: "detached" });
    expect(emitted.map((entry) => entry.event)).toEqual(expect.arrayContaining(["queue:updated", "session:updated"]));
  });

  it("keeps a wake that also carries an attached sibling's update", async () => {
    const p = session();
    const [c, sibling] = [session(p), session(p)];
    const first = queuedWake(p, c);
    const second = queuedWake(p, sibling);
    expect(second.queueItemId).toBe(first.queueItemId);
    const res = await detach(p, { childSessionId: c });
    expect(res.body.withdrawnQueueItems).toBe(0);
    expect(queueStatus(first.queueItemId)).toBe("pending");
  });

  it("drops a reply the detached child was holding for its parent, and leaves a sibling's", async () => {
    const p = session();
    const [c, sibling] = [session(p), session(p)];
    registry.holdInterimReply(c, { text: "interim", workItemId: "AAA-1", at: Date.now() }, 25);
    registry.holdInterimReply(sibling, { text: "interim", workItemId: "AAA-1", at: Date.now() }, 25);
    await detach(p, { childSessionId: c });
    expect(registry.listHeldInterimReplySessionIds()).toEqual(expect.arrayContaining([sibling]));
    expect(registry.listHeldInterimReplySessionIds()).not.toContain(c);
  });

  it("leaves a grandchild's held reply alone: it is aimed at the grandchild's own parent", async () => {
    const p = session();
    const c = session(p);
    const g = session(c);
    registry.holdInterimReply(g, { text: "interim", workItemId: "AAA-1", at: Date.now() }, 25);
    expect((await detach(p, { childSessionId: g })).status).toBe(200);
    expect(registry.listHeldInterimReplySessionIds()).toContain(g);
  });

  describe("the child-watch heartbeat", () => {
    const armed = (id: string) => heartbeats.listHeartbeatsForSession(id).filter((heartbeat) => heartbeat.purpose === "child-watch" && heartbeat.status === "armed");

    it("is disarmed with reason children-detached when detach-all leaves no attached open child", async () => {
      const p = session();
      const children = [session(p, { running: true }), session(p, { running: true })];
      watch.armChildWatch(p);
      expect(armed(p)).toHaveLength(1);
      const res = await detach(p, {}, asSession(p));
      expect(res.body.heartbeat).toBe("disarmed");
      expect(armed(p)).toHaveLength(0);
      expect(db.prepare("SELECT disarmed_reason FROM heartbeats WHERE owner_session_id = ? AND purpose = 'child-watch'").pluck().all(p)).toEqual(["children-detached"]);
      expect(children).toHaveLength(2);
      // A repeat finds none armed.
      expect((await detach(p, {})).body.heartbeat).toBe("none");
    });

    it("stays armed while a child the parent listens to is still open", async () => {
      const p = session();
      const [detachedChild, open] = [session(p, { running: true }), session(p, { running: true })];
      watch.armChildWatch(p);
      const res = await detach(p, { childSessionId: detachedChild });
      expect(res.body.heartbeat).toBe("armed");
      expect(armed(p)).toHaveLength(1);
      expect(open).toBeTruthy();
    });

    it("does not count an open Todo that a detached child is executing", async () => {
      const p = session();
      const c = session(p, { employee: "worker" });
      const anchor = workItems.createWorkItem({ title: "anchor", source: "human", status: "executing", assignee: "someone" });
      const delegated = workItems.createWorkItem({
        title: "delegated step", source: "delegation", parentId: anchor.id, status: "executing", assignee: "worker", sourceRef: `delegate:${p}:step`,
      });
      workItems.linkSession(delegated.id, c, null, "execute");
      expect(watch.openChildrenOf(p).todoIds).toContain(delegated.id);
      watch.armChildWatch(p);
      const res = await detach(p, { childSessionId: c }, asSession(p));
      expect(res.status).toBe(200);
      expect(watch.openChildrenOf(p).todoIds).not.toContain(delegated.id);
      expect(res.body.heartbeat).toBe("disarmed");
    });

    it("disarms once the remaining attached children have all settled", async () => {
      const p = session();
      const [detachedChild, settled] = [session(p, { running: true }), session(p)];
      watch.armChildWatch(p);
      expect((await detach(p, { childSessionId: detachedChild })).body.heartbeat).toBe("disarmed");
      expect(settled).toBeTruthy();
    });
  });
});

describe("reattach", () => {
  it("removes the detachment, queues nothing, and reports the child's state", async () => {
    const p = session();
    const c = session(p);
    const todo = workItems.createWorkItem({ title: "child work", source: "human", status: "executing", assignee: "worker" });
    workItems.linkSession(todo.id, c, null, "execute");
    await detach(p, { childSessionId: c });
    detachments.noteSuppressed(p, c);
    const queued = () => db.prepare("SELECT COUNT(*) FROM queue_items").pluck().get();
    const deliveriesBefore = db.prepare("SELECT COUNT(*) FROM callback_deliveries").pluck().get();
    const queuedBefore = queued();

    const res = await reattach(p, { childSessionId: c }, asSession(p));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      childSessionId: c, reattached: true, suppressedWhileDetached: 1,
      child: { status: "idle", workItem: { id: todo.id, status: "executing" } },
    });
    expect(typeof res.body.child.lastActivity).toBe("string");
    expect(detachments.hasActiveDetachments(p)).toBe(false);
    expect(queued()).toBe(queuedBefore);
    expect(db.prepare("SELECT COUNT(*) FROM callback_deliveries").pluck().get()).toBe(deliveriesBefore);
    expect(rows()).toEqual([{ p, c, r: expect.any(String) }]); // kept as the audit record
  });

  it("is a no-op, saying so, when the child was not detached", async () => {
    const p = session();
    const c = session(p);
    const res = await reattach(p, { childSessionId: c });
    expect(res).toMatchObject({ status: 200, body: { reattached: false, childSessionId: c, child: { workItem: null } } });
    expect(rows()).toEqual([]);
  });

  it("with the session's own id re-attaches every child it detached from", async () => {
    const p = session();
    const [a, b] = [session(p), session(p)];
    await detach(p, {});
    const res = await reattach(p, { childSessionId: p }, asSession(p));
    expect(res.status).toBe(200);
    expect(res.body.reattached).toBe(true);
    expect(res.body.children.map((child: { childSessionId: string }) => child.childSessionId).sort()).toEqual([a, b].sort());
    expect(detachments.hasActiveDetachments(p)).toBe(false);
  });

  it("re-attaches a child that no longer reports to the session when the detachment is still active", async () => {
    const p = session();
    const stray = session();
    detachments.detach(p, stray, "operator");
    expect((await reattach(p, { childSessionId: stray })).body).toMatchObject({ childSessionId: stray, reattached: true });
    expect(detachments.activeDetachments(p)).toEqual([]);
    // With no detachment left to lift, a session outside the tree is still unknown to it.
    expect((await reattach(p, { childSessionId: stray })).status).toBe(404);
  });

  it("detaches again after a reattach", async () => {
    const p = session();
    const c = session(p);
    await detach(p, { childSessionId: c });
    await reattach(p, { childSessionId: c });
    const again = await detach(p, { childSessionId: c });
    expect(again.body.detached[0].alreadyDetached).toBe(false);
    expect(detachments.detachedSourceFor(p, c)).toBeDefined();
  });
});

describe("the session read", () => {
  it("carries detachments on the parent and parentDetached on the child, [] and null otherwise", async () => {
    const p = session();
    const c = session(p);
    const other = session(p);
    const before = await request("GET", `/api/sessions/${p}`, { headers: operator });
    expect(before.body).toMatchObject({ detachments: [], parentDetached: null });

    await detach(p, { childSessionId: c });
    detachments.noteSuppressed(p, c);
    const parent = await request("GET", `/api/sessions/${p}`, { headers: operator });
    expect(parent.body.detachments).toEqual([{ childSessionId: c, createdAt: expect.any(String), createdBy: "operator", suppressed: 1 }]);
    expect(parent.body.parentDetached).toBeNull();
    const child = await request("GET", `/api/sessions/${c}`, { headers: operator });
    expect(child.body.parentDetached).toEqual({ parentSessionId: p, createdAt: expect.any(String) });
    expect(child.body.detachments).toEqual([]);
    const sibling = await request("GET", `/api/sessions/${other}`, { headers: operator });
    expect(sibling.body).toMatchObject({ detachments: [], parentDetached: null });

    await reattach(p, { childSessionId: c });
    const healed = await request("GET", `/api/sessions/${c}`, { headers: operator });
    expect(healed.body.parentDetached).toBeNull();
  });

  it("carries both fields on every row of the session list", async () => {
    const p = session();
    const c = session(p);
    await detach(p, { childSessionId: c });
    const list = await request("GET", "/api/sessions", { headers: operator });
    const sessions: any[] = Array.isArray(list.body) ? list.body : list.body.sessions;
    const byId = new Map(sessions.map((entry) => [entry.id, entry]));
    expect(byId.get(c)?.parentDetached).toMatchObject({ parentSessionId: p });
    expect(byId.get(p)?.detachments).toHaveLength(1);
    expect(sessions.every((entry) => Array.isArray(entry.detachments) && "parentDetached" in entry)).toBe(true);
  });
});
