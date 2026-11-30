import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMentionHarness, mentionTestHome, sessionHeaders } from "./todo-mentions-harness.js";

/**
 * One reporting walk behind detach, re-attach, the Todo refusal, every gate and the child-watch's
 * open children, against the real gateway API, registry, Todo store and outbox (temp HUNDREDFOLD_HOME).
 * A delegation that has landed in a live session whose brief turn has not started is part of the tree.
 */
mentionTestHome("hundredfold-detach-walk-");

vi.mock("../../sessions/callbacks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/callbacks.js")>();
  return { ...actual, deliverClaimedSessionDelivery: async () => "accepted" as const };
});

let h: Awaited<ReturnType<typeof loadMentionHarness>>;
let db: import("better-sqlite3").Database;
let detachments: typeof import("../../sessions/detachments.js");
let watch: typeof import("../../heartbeats/child-watch.js");
let heartbeats: typeof import("../../heartbeats/store.js");

beforeAll(async () => {
  h = await loadMentionHarness();
  db = (await import("../../shared/db.js")).initDb();
  detachments = await import("../../sessions/detachments.js");
  watch = await import("../../heartbeats/child-watch.js");
  heartbeats = await import("../../heartbeats/store.js");
}, 60_000);

beforeEach(() => {
  db.prepare("DELETE FROM session_detachments").run();
  db.prepare("DELETE FROM heartbeats").run();
});

const parentSession = () => h.employeeSession("org-root", "parent");
const detachCall = (parentId: string, body: Record<string, unknown> = {}) => h.call("POST", `/api/sessions/${parentId}/detach`, body, sessionHeaders(parentId));
const reattachCall = (parentId: string, body: Record<string, unknown>) => h.call("POST", `/api/sessions/${parentId}/reattach`, body, sessionHeaders(parentId));
const armed = (sessionId: string) => heartbeats.listHeartbeatsForSession(sessionId).filter((heartbeat) => heartbeat.purpose === "child-watch" && heartbeat.status === "armed");
const rows = (parentId: string) => db.prepare("SELECT child_session_id AS c FROM session_detachments WHERE parent_session_id = ? AND reattached_at IS NULL").pluck().all(parentId);

/** `p` delegates a Todo into the live session `holder` already has on it; the brief has landed and its turn has not started. */
async function landedDelegation() {
  const p = parentSession();
  const todo = h.store.createWorkItem({ title: "landing", source: "human", status: "executing", assignee: "worker" });
  const holder = h.executing(todo.id, "worker");
  const landed = await h.call("POST", "/api/delegations", { workItemId: todo.id, employee: "worker", task: "do the work" }, sessionHeaders(p.id));
  expect(landed.body).toMatchObject({ reused: true, sessionId: holder.id });
  return { p, holder };
}

describe("a delegation that has landed in a live session and not started", () => {
  it("is named by detach-all", async () => {
    const { p, holder } = await landedDelegation();

    const all = await detachCall(p.id);

    expect(all.status).toBe(200);
    expect(all.body.detached.map((entry: { childSessionId: string }) => entry.childSessionId)).toEqual([holder.id]);
    expect(rows(p.id)).toEqual([holder.id]);
  });

  it("can be detached and re-attached by its id", async () => {
    const { p, holder } = await landedDelegation();

    const one = await detachCall(p.id, { childSessionId: holder.id });
    const back = await reattachCall(p.id, { childSessionId: holder.id });

    expect(one.status).toBe(200);
    expect(one.body.detached).toEqual([expect.objectContaining({ childSessionId: holder.id, alreadyDetached: false })]);
    expect(back).toMatchObject({ status: 200, body: { reattached: true } });
    expect(rows(p.id)).toEqual([]);
  });

  it("is gated once its brief turn starts: the relay, the walk of a source below it, and a replayed delivery", async () => {
    const { p, holder } = await landedDelegation();
    const grandchild = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `gc:${crypto.randomUUID()}`, connector: "web", employee: "worker", parentSessionId: holder.id });
    await detachCall(p.id);
    h.runBriefTurn(holder.id);

    expect(h.delegation.reportingParentSessionId(h.registry.getSession(holder.id)!)).toBe(p.id);
    expect(detachments.detachedSourceFor(p.id, holder.id)).toMatchObject({ childSessionId: holder.id });
    expect(detachments.detachedSourceFor(p.id, grandchild.id)).toMatchObject({ childSessionId: holder.id });
    const { delivery } = h.registry.claimSessionDelivery({
      targetSessionId: p.id, sourceKind: "session", sourceId: holder.id, sourceAttempt: "turn-1", sourceOutcome: "completed", sourceVersion: 1,
      deliveryKind: "parent-completion", payload: { message: "done", displayMessage: "done" },
    });
    expect(detachments.suppressDetachedDelivery(delivery)).toBeDefined();
    expect(h.registry.getSessionDelivery(delivery.id)).toMatchObject({ status: "dead_letter" });
  });

  it("reaches a session below a detached child through a delegation that has landed in it and not started", async () => {
    const p = parentSession();
    const c = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `c:${crypto.randomUUID()}`, connector: "web", employee: "worker", parentSessionId: p.id });
    const z = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `z:${crypto.randomUUID()}`, connector: "web", employee: "worker", parentSessionId: c.id });
    const todo = h.store.createWorkItem({ title: "landing", source: "human", status: "executing", assignee: "worker" });
    const holder = h.executing(todo.id, "worker");
    // `z`, which reports to `c`, hands `holder` a Todo: until the brief runs, `holder` reports to whoever it did before.
    const landed = await h.call("POST", "/api/delegations", { workItemId: todo.id, employee: "worker", task: "carry on" }, sessionHeaders(z.id));
    expect(landed.body).toMatchObject({ reused: true, sessionId: holder.id });
    await detachCall(p.id);

    expect(rows(p.id)).toEqual([c.id]);
    expect(h.delegation.reportingParentSessionId(h.registry.getSession(holder.id)!)).not.toBe(z.id);
    expect(detachments.detachedSourceFor(p.id, holder.id)).toMatchObject({ childSessionId: c.id });
  });

  it("follows every edge of a session: a recorded hop elsewhere does not hide the landed brief that leads to a detached child", async () => {
    const p = parentSession();
    const elsewhere = parentSession();
    const c = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `c:${crypto.randomUUID()}`, connector: "web", employee: "worker", parentSessionId: p.id });
    const z = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `z:${crypto.randomUUID()}`, connector: "web", employee: "worker", parentSessionId: c.id });
    const todo = h.store.createWorkItem({ title: "landing", source: "human", status: "executing", assignee: "worker" });
    const holder = h.executing(todo.id, "worker");
    // `holder` reports to `elsewhere` today; `z`, below `c`, has landed a brief in it that has not started.
    db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(elsewhere.id, holder.id);
    const landed = await h.call("POST", "/api/delegations", { workItemId: todo.id, employee: "worker", task: "carry on" }, sessionHeaders(z.id));
    expect(landed.body).toMatchObject({ reused: true, sessionId: holder.id });
    expect(h.delegation.reportsToNow(holder.id)).toEqual([elsewhere.id, z.id]);
    await detachCall(p.id, { childSessionId: c.id });

    expect(detachments.detachedSourceFor(p.id, holder.id)).toMatchObject({ childSessionId: c.id });
    expect(detachments.detachedSourceFor(elsewhere.id, holder.id)).toBeUndefined();
    const { delivery } = h.registry.claimSessionDelivery({
      targetSessionId: p.id, sourceKind: "session", sourceId: holder.id, sourceAttempt: "turn-1", sourceOutcome: "completed", sourceVersion: 1,
      deliveryKind: "parent-completion", payload: { message: "done", displayMessage: "done" },
    });
    expect(detachments.suppressDetachedDelivery(delivery)).toMatchObject({ childSessionId: c.id });
    expect(h.registry.getSessionDelivery(delivery.id)).toMatchObject({ status: "dead_letter" });
  });

  it("stays attached to a session that reports to somebody else", async () => {
    const { p, holder } = await landedDelegation();
    const other = parentSession();

    const refused = await detachCall(other.id, { childSessionId: holder.id });

    // `other` never delegated to it and does not parent it.
    expect(refused.status).toBe(404);
    expect(rows(p.id)).toEqual([]);
  });
});

describe("open children after the walk", () => {
  it("does not keep the child-watch armed for a session a foreign delegation has since landed in", async () => {
    const p = parentSession();
    const q = parentSession();
    const todo = h.store.createWorkItem({ title: "reassigned work", source: "human", status: "executing", assignee: "worker" });
    const held = h.executing(todo.id, "worker");
    // `p` started it; `q` hands it a Todo, and once that brief runs it reports to `q`.
    db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(p.id, held.id);
    expect((await h.call("POST", "/api/delegations", { workItemId: todo.id, employee: "worker", task: "carry on" }, sessionHeaders(q.id))).status).toBe(200);
    h.runBriefTurn(held.id);
    watch.armChildWatch(p.id);
    expect(armed(p.id)).toHaveLength(1);

    const all = await detachCall(p.id);

    expect(all.body.detached).toEqual([]);
    expect(watch.openChildrenOf(p.id).sessionIds).toEqual([]);
    expect(all.body.heartbeat).toBe("disarmed");
    expect(armed(p.id)).toEqual([]);
  });

  it("counts a session whose delegation has landed and not started as an open child of the delegator", async () => {
    const { p, holder } = await landedDelegation();
    expect(watch.openChildrenOf(p.id).sessionIds).toEqual([holder.id]);
    await detachCall(p.id);
    expect(watch.openChildrenOf(p.id).sessionIds).toEqual([]);
  });
});
