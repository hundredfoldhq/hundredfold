import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-child-settle-detached-"));
process.env.HUNDREDFOLD_HOME = tmp;

// The wake is claimed in the real outbox; only the HTTP hop to the message
// route is stood in for (the route itself is covered in
// gateway/__tests__/child-settle-wake-route.test.ts).
const delivered: string[] = [];
vi.mock("../../sessions/callbacks.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/callbacks.js")>()),
  deliverClaimedSessionDelivery: vi.fn(async (id: string) => {
    delivered.push(id);
    return "accepted";
  }),
}));

let store: typeof import("../store.js");
let transitions: typeof import("../transitions.js");
let wake: typeof import("../child-settle-wake.js");
let registry: typeof import("../../sessions/registry.js");
let detachments: typeof import("../../sessions/detachments.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  transitions = await import("../transitions.js");
  wake = await import("../child-settle-wake.js");
  registry = await import("../../sessions/registry.js");
  detachments = await import("../../sessions/detachments.js");
  db = (await import("../../shared/db.js")).initDb();
});

const OWNER = "tree-owner";
const WORKER = "tree-worker";
const deps = {
  isEmployee: (name: string) => name === OWNER || name === WORKER,
  redispatch: vi.fn((_id: string, _reason: string) => ({ status: "executing" as const })),
};

beforeEach(() => {
  // A row an earlier test left pending would be met by this one's startup pass.
  db.prepare("DELETE FROM work_item_child_settles").run();
  db.prepare("DELETE FROM session_detachments").run();
  delivered.length = 0;
  deps.redispatch.mockClear();
  deps.redispatch.mockImplementation(() => ({ status: "executing" as const }));
  wake.setReleaseChildWatchIfSettled(null);
});

afterEach(() => {
  vi.useRealTimers();
});

let counter = 0;
type SessionStatus = "idle" | "running" | "interrupted" | "error" | "waiting";

/** A session of `employee` linked to `workItemId` to execute it. */
function sessionOn(employee: string, workItemId: string | null, status: SessionStatus = "idle", over: { parent?: string; archived?: boolean; role?: string } = {}) {
  counter += 1;
  const session = registry.createSession({
    engine: "claude",
    source: "web",
    sourceRef: `web:wake-${counter}`,
    employee,
    ...(over.parent ? { parentSessionId: over.parent } : {}),
  });
  db.prepare("UPDATE sessions SET status = ?, work_item_id = ?, work_item_role = ?, archived_at = ? WHERE id = ?")
    .run(status, workItemId, workItemId ? over.role ?? "execute" : null, over.archived ? new Date().toISOString() : null, session.id);
  return session.id;
}

/** An executing parent owned by OWNER, with that employee's session linked to it. */
function parentWithOwner(status: "executing" | "blocked" = "executing", ownerStatus: SessionStatus = "idle") {
  counter += 1;
  const parent = store.createWorkItem({ title: `parent ${counter}`, status, source: "session", assignee: OWNER });
  const ownerSession = sessionOn(OWNER, parent.id, ownerStatus);
  return { parent, ownerSession };
}

function childOf(parentId: string, title = "child") {
  counter += 1;
  return store.createWorkItem({ title: `${title} ${counter}`, status: "executing", source: "session", assignee: WORKER, parentId });
}

function settle(childId: string, to: "in_review" | "blocked" | "done" | "cancelled" = "in_review", actor = "board-walk", note?: string) {
  return transitions.transition(childId, to, actor, { human: true, ...(note ? { detail: { note } } : {}) });
}

const rowsOf = (parentId: string) => db.prepare("SELECT * FROM work_item_child_settles WHERE parent_id = ? ORDER BY id").all(parentId) as Array<{ outcome: string | null; flushed_at: string | null; delivery_id: string | null }>;
const deliveryOf = (id: string) => registry.getSessionDelivery(id)!;

/** The session that executes `childTodoId` for the owner's session `ownerSession`: its child. */
function delegateOf(ownerSession: string, childTodoId: string, status: SessionStatus = "idle") {
  return sessionOn(WORKER, childTodoId, status, { parent: ownerSession });
}

const suppressedOf = (parentSession: string, childSession: string) =>
  db.prepare("SELECT suppressed FROM session_detachments WHERE parent_session_id = ? AND child_session_id = ?").pluck().get(parentSession, childSession) as number;

describe("G2: a child Todo below a session the owner's session detached from", () => {
  // The detach refusal is checked once, so a detachment can be on record for a Todo the session now owns and is working
  // (here written straight to the store). A wake to the session that owns the open parent is delivered, never counted
  // as suppressed (FR-005a).
  it("wakes the session that owns the open parent, and counts nothing suppressed", () => {
    const { parent, ownerSession } = parentWithOwner();
    const child = childOf(parent.id);
    const delegate = delegateOf(ownerSession, child.id);
    detachments.detach(ownerSession, delegate, "operator");
    settle(child.id, "in_review", `session:${delegate}`);

    wake.flushChildSettles(parent.id, deps);

    expect(delivered).toHaveLength(1);
    expect(deliveryOf(delivered[0]!)).toMatchObject({ targetSessionId: ownerSession, deliveryKind: "todo-child-settled" });
    expect(rowsOf(parent.id)).toEqual([expect.objectContaining({ outcome: "woken" })]);
    expect(suppressedOf(ownerSession, delegate)).toBe(0);
    expect(deps.redispatch).not.toHaveBeenCalled();
  });

  it("tells the owner of every child that settled, the detached ones included", () => {
    const { parent, ownerSession } = parentWithOwner();
    const detachedChild = childOf(parent.id, "detached child");
    const detachedDelegate = delegateOf(ownerSession, detachedChild.id);
    const heard = childOf(parent.id, "heard child");
    detachments.detach(ownerSession, detachedDelegate, "operator");
    settle(detachedChild.id, "in_review", "board-walk");
    settle(heard.id, "in_review", "board-walk");

    wake.flushChildSettles(parent.id, deps);

    expect(delivered).toHaveLength(1);
    const { message } = deliveryOf(delivered[0]!).payload;
    expect(message).toContain(heard.id);
    expect(message).toContain(detachedChild.id);
    expect(rowsOf(parent.id).map((row) => row.outcome)).toEqual(["woken", "woken"]);
    expect(suppressedOf(ownerSession, detachedDelegate)).toBe(0);
  });

  it("tells the owner of a Todo executed by a session further down the detached subtree", () => {
    const { parent, ownerSession } = parentWithOwner();
    const child = childOf(parent.id);
    // The detached session did not execute the Todo itself: its own child did.
    const detachedSession = sessionOn(WORKER, null, "idle", { parent: ownerSession });
    const grandchildSession = delegateOf(detachedSession, child.id);
    detachments.detach(ownerSession, detachedSession, "operator");
    settle(child.id, "done", `session:${grandchildSession}`);

    wake.flushChildSettles(parent.id, deps);

    expect(delivered).toHaveLength(1);
    expect(rowsOf(parent.id)).toEqual([expect.objectContaining({ outcome: "woken" })]);
    expect(suppressedOf(ownerSession, detachedSession)).toBe(0);
  });

  it("wakes nobody and starts nothing for a parent that has left executing (in_review)", () => {
    const { parent, ownerSession } = parentWithOwner("executing");
    const child = childOf(parent.id);
    const delegate = delegateOf(ownerSession, child.id);
    detachments.detach(ownerSession, delegate, "operator");
    settle(child.id, "in_review", `session:${delegate}`);
    transitions.transition(parent.id, "in_review", "operator", { human: true });

    wake.flushChildSettles(parent.id, deps);

    expect(delivered).toEqual([]);
    expect(deps.redispatch).not.toHaveBeenCalled();
    expect(suppressedOf(ownerSession, delegate)).toBe(0);
  });

  it("does not start the work the detach silenced when the owner's session cannot be woken (the re-dispatch fallback)", () => {
    const { parent, ownerSession } = parentWithOwner();
    const child = childOf(parent.id);
    const delegate = delegateOf(ownerSession, child.id);
    detachments.detach(ownerSession, delegate, "operator");
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(ownerSession);
    settle(child.id, "in_review", `session:${delegate}`);

    wake.flushChildSettles(parent.id, deps);

    expect(deps.redispatch).not.toHaveBeenCalled();
    expect(delivered).toEqual([]);
    expect(rowsOf(parent.id)).toEqual([expect.objectContaining({ outcome: "detached" })]);
  });

  it("still re-dispatches for a live row when the owner's session cannot be woken", () => {
    const { parent, ownerSession } = parentWithOwner();
    const silenced = childOf(parent.id);
    const silencedDelegate = delegateOf(ownerSession, silenced.id);
    const heard = childOf(parent.id);
    detachments.detach(ownerSession, silencedDelegate, "operator");
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(ownerSession);
    settle(silenced.id, "in_review", "board-walk");
    settle(heard.id, "in_review", "board-walk");

    wake.flushChildSettles(parent.id, deps);

    expect(deps.redispatch).toHaveBeenCalledTimes(1);
    expect(rowsOf(parent.id).map((row) => row.outcome).sort()).toEqual(["detached", "redispatched"]);
  });

  it("a re-attached child wakes the owner again", () => {
    const { parent, ownerSession } = parentWithOwner();
    const child = childOf(parent.id);
    const delegate = delegateOf(ownerSession, child.id);
    detachments.detach(ownerSession, delegate, "operator");
    detachments.reattach(ownerSession, delegate, "operator");
    settle(child.id, "in_review", "board-walk");

    wake.flushChildSettles(parent.id, deps);

    expect(delivered).toHaveLength(1);
    expect(rowsOf(parent.id)).toEqual([expect.objectContaining({ outcome: "woken" })]);
  });

  it("B9: a settle under a child that is not detached from wakes the owner exactly as before, beside a detached one", () => {
    const { parent, ownerSession } = parentWithOwner();
    const silenced = childOf(parent.id, "silenced child");
    const silencedDelegate = delegateOf(ownerSession, silenced.id);
    const heard = childOf(parent.id, "heard child");
    delegateOf(ownerSession, heard.id);
    detachments.detach(ownerSession, silencedDelegate, "operator");
    // Moved by the board walk, not by its own session, whose callback would otherwise tell the owner.
    settle(heard.id, "in_review", "board-walk", "Opened the PR.");

    wake.flushChildSettles(parent.id, deps);

    expect(delivered).toHaveLength(1);
    const delivery = deliveryOf(delivered[0]!);
    expect(delivery).toMatchObject({ targetSessionId: ownerSession, sourceId: parent.id, deliveryKind: "todo-child-settled" });
    expect(delivery.payload.message).toContain(heard.id);
    expect(delivery.payload.message).toContain("Opened the PR.");
    expect(rowsOf(parent.id)).toEqual([expect.objectContaining({ outcome: "woken", delivery_id: delivery.id })]);
    expect(suppressedOf(ownerSession, silencedDelegate)).toBe(0);
  });
});
