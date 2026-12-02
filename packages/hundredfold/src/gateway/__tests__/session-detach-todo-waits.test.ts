import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMentionHarness, mentionTestHome, sessionHeaders } from "./todo-mentions-harness.js";

/**
 * A session that owns an open Todo waits on its child Todos' wakes. The detach refusal names them, judged by the
 * owner-session resolution the wake itself uses (FR-005), and the wake is judged again when it is sent, since the Todo
 * can change after the refusal (FR-005a). Real gateway API, registry, Todo store, transitions and outbox (temp HUNDREDFOLD_HOME).
 */
mentionTestHome("hundredfold-detach-waits-");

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
let detachments: typeof import("../../sessions/detachments.js");
let transitions: typeof import("../../work-items/transitions.js");
let wake: typeof import("../../work-items/child-settle-wake.js");

beforeAll(async () => {
  h = await loadMentionHarness();
  db = (await import("../../shared/db.js")).initDb();
  detachments = await import("../../sessions/detachments.js");
  transitions = await import("../../work-items/transitions.js");
  wake = await import("../../work-items/child-settle-wake.js");
}, 60_000);

beforeEach(() => {
  db.prepare("DELETE FROM session_detachments").run();
  db.prepare("DELETE FROM work_item_child_settles").run();
  db.prepare("DELETE FROM heartbeats").run();
  delivered.length = 0;
  redispatch.mockClear();
});

const redispatch = vi.fn(() => ({ status: "executing" as const }));
const deps = { isEmployee: (name: string) => name === "org-root" || name === "worker", redispatch };

const OWNER = "org-root";
const ownerSession = () => h.employeeSession(OWNER, "owner");
const childSession = (parentId: string) =>
  h.registry.createSession({ engine: "codex", source: "web", sourceRef: `child:${crypto.randomUUID()}`, connector: "web", employee: "worker", parentSessionId: parentId });
const detachCall = (parentId: string, childId: string) => h.call("POST", `/api/sessions/${parentId}/detach`, { childSessionId: childId }, sessionHeaders(parentId));
const reattachCall = (parentId: string, childId: string) => h.call("POST", `/api/sessions/${parentId}/reattach`, { childSessionId: childId }, sessionHeaders(parentId));
const executingTodo = (title: string, extra: Partial<Parameters<typeof h.store.createWorkItem>[0]> = {}) =>
  h.store.createWorkItem({ title, source: "human", status: "executing", assignee: OWNER, ...extra });
const stepOf = (parentId: string, status: "executing" | "backlog" = "executing") =>
  h.store.createWorkItem({ title: "step", source: "human", parentId, status, assignee: "worker" });
const settleStep = (todoId: string, to: "in_review" | "done" = "in_review", actor = "board-walk") => transitions.transition(todoId, to, actor, { human: true } as never);
const rowOutcomes = (parentId: string) => db.prepare("SELECT outcome FROM work_item_child_settles WHERE parent_id = ? ORDER BY id").pluck().all(parentId);
const wokenSessions = () => delivered.map((id) => h.registry.getSessionDelivery(id)!.targetSessionId);
const suppressed = (parentId: string, childId: string) =>
  db.prepare("SELECT suppressed FROM session_detachments WHERE parent_session_id = ? AND child_session_id = ?").pluck().get(parentId, childId) as number;

describe("the refusal is judged the way the wake picks its target", () => {
  it("names the child Todos of a Todo the session owns as its creator, with no execute link", async () => {
    const p = ownerSession();
    const c = childSession(p.id);
    const plan = executingTodo("plan", { source: "session", sourceRef: `session:${p.id}:plan` });
    expect(wake.parentOwnerSession(h.store.getWorkItem(plan.id)!, OWNER)?.id).toBe(p.id);
    const step = stepOf(plan.id);
    h.store.linkSession(step.id, c.id, null, "execute");

    const res = await detachCall(p.id, c.id);

    expect(res.status).toBe(409);
    expect(res.body.blockingTodos).toEqual([step.id]);
    expect(db.prepare("SELECT COUNT(*) FROM session_detachments").pluck().get()).toBe(0);
  });

  it("does not refuse a session that is not the owner session of the Todo", async () => {
    const p = ownerSession();
    const owner = ownerSession();
    const c = childSession(p.id);
    const plan = executingTodo("plan");
    h.store.linkSession(plan.id, owner.id, null, "execute");
    const step = stepOf(plan.id);
    h.store.linkSession(step.id, c.id, null, "execute");

    expect((await detachCall(p.id, c.id)).status).toBe(200);
  });
});

describe("a settle wake to the session that owns the open Todo is delivered", () => {
  it("wakes a session whose Todo was sent back to executing after it detached (the live sequence)", async () => {
    const p = ownerSession();
    const c = childSession(p.id);
    const plan = executingTodo("plan");
    h.store.linkSession(plan.id, p.id, null, "execute");
    const step = stepOf(plan.id);
    h.store.linkSession(step.id, c.id, null, "execute");

    expect((await detachCall(p.id, c.id)).status).toBe(409);
    transitions.transition(plan.id, "in_review", "operator", { human: true } as never);
    expect((await detachCall(p.id, c.id)).status).toBe(200);
    transitions.transition(plan.id, "executing", "operator", { human: true } as never);
    settleStep(step.id, "in_review", `session:${c.id}`);
    wake.flushChildSettles(plan.id, deps);

    expect(wokenSessions()).toEqual([p.id]);
    expect(rowOutcomes(plan.id)).toEqual(["woken"]);
    expect(suppressed(p.id, c.id)).toBe(0);
  });

  it("wakes a session that owns the Todo as its creator, with no execute link, though a detachment is on record", () => {
    const p = ownerSession();
    const c = childSession(p.id);
    const plan = executingTodo("plan", { source: "session", sourceRef: `session:${p.id}:plan` });
    const step = stepOf(plan.id);
    h.store.linkSession(step.id, c.id, null, "execute");
    detachments.detach(p.id, c.id, "operator");

    settleStep(step.id, "in_review", `session:${c.id}`);
    wake.flushChildSettles(plan.id, deps);

    expect(wokenSessions()).toEqual([p.id]);
    expect(suppressed(p.id, c.id)).toBe(0);
  });

  it("wakes a session when a backlog child is executed later below the child it detached from", async () => {
    const p = ownerSession();
    const c = childSession(p.id);
    const plan = executingTodo("plan");
    h.store.linkSession(plan.id, p.id, null, "execute");
    const step = stepOf(plan.id, "backlog");
    expect((await detachCall(p.id, c.id)).status).toBe(200);
    // Later the detached child's own delegate takes the step up.
    const g = childSession(c.id);
    h.store.linkSession(step.id, g.id, null, "execute");
    transitions.transition(step.id, "executing", "operator", { human: true } as never);

    settleStep(step.id, "done");
    wake.flushChildSettles(plan.id, deps);

    expect(wokenSessions()).toEqual([p.id]);
    expect(rowOutcomes(plan.id)).toEqual(["woken"]);
  });

  it("wakes a session whose notifyParent: false spawn later executes a child Todo of its own Todo", async () => {
    const p = ownerSession();
    const plan = executingTodo("plan");
    h.store.linkSession(plan.id, p.id, null, "execute");
    const step = stepOf(plan.id, "backlog");
    const spawned = await h.call("POST", "/api/sessions", { prompt: "go", engine: "codex", notifyParent: false }, sessionHeaders(p.id));
    expect(spawned).toMatchObject({ status: 201, body: { notifyParent: false } });
    h.store.linkSession(step.id, spawned.body.id, null, "execute");
    transitions.transition(step.id, "executing", "operator", { human: true } as never);

    settleStep(step.id, "in_review", `session:${spawned.body.id}`);
    wake.flushChildSettles(plan.id, deps);

    expect(wokenSessions()).toEqual([p.id]);
    expect(suppressed(p.id, spawned.body.id)).toBe(0);
  });

  it("wakes a session an owner fallback has landed on, after the detach was allowed because another session owned the Todo", async () => {
    const q = ownerSession();
    const p = ownerSession();
    const c = childSession(p.id);
    const plan = executingTodo("plan");
    h.store.linkSession(plan.id, q.id, null, "execute");
    h.store.linkSession(plan.id, p.id, null, "execute");
    transitions.transition(plan.id, "blocked", "operator", { blockKind: "needs_input", manual: true, human: true } as never);
    const step = stepOf(plan.id);
    h.store.linkSession(step.id, c.id, null, "execute");
    // `q` is the newer session, so it is the owner when the detach is asked.
    db.prepare("UPDATE sessions SET last_activity = ? WHERE id = ?").run("2099-01-01T00:00:00.000Z", q.id);
    expect(wake.parentOwnerSession(h.store.getWorkItem(plan.id)!, OWNER)?.id).toBe(q.id);
    expect((await detachCall(p.id, c.id)).status).toBe(200);
    h.registry.updateSession(q.id, { status: "error" } as never);
    expect(wake.parentOwnerSession(h.store.getWorkItem(plan.id)!, OWNER)?.id).toBe(p.id);

    settleStep(step.id, "done");
    wake.flushChildSettles(plan.id, deps);

    expect(wokenSessions()).toEqual([p.id]);
  });

  it("still sends nothing to the detached owner's tree when the Todo is not one it is working: in_review, and a re-attach restores nothing extra", async () => {
    const p = ownerSession();
    const c = childSession(p.id);
    const plan = executingTodo("plan");
    h.store.linkSession(plan.id, p.id, null, "execute");
    const step = stepOf(plan.id);
    h.store.linkSession(step.id, c.id, null, "execute");
    transitions.transition(plan.id, "in_review", "operator", { human: true } as never);
    expect((await detachCall(p.id, c.id)).status).toBe(200);

    settleStep(step.id, "in_review", `session:${c.id}`);
    wake.flushChildSettles(plan.id, deps);

    expect(delivered).toEqual([]);
    expect(redispatch).not.toHaveBeenCalled();
    expect((await reattachCall(p.id, c.id)).status).toBe(200);
  });

  it("does not start work the detach silenced when the owner has no session to wake", () => {
    const p = ownerSession();
    const c = childSession(p.id);
    const plan = executingTodo("plan");
    h.store.linkSession(plan.id, p.id, null, "execute");
    const step = stepOf(plan.id);
    h.store.linkSession(step.id, c.id, null, "execute");
    detachments.detach(p.id, c.id, "operator");
    h.registry.updateSession(p.id, { status: "error" } as never);

    settleStep(step.id, "in_review", `session:${c.id}`);
    wake.flushChildSettles(plan.id, deps);

    expect(delivered).toEqual([]);
    expect(redispatch).not.toHaveBeenCalled();
    expect(rowOutcomes(plan.id)).toEqual(["detached"]);
    expect(suppressed(p.id, c.id)).toBe(1);
  });
});
