import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-todo-detach-owner-"));
process.env.HUNDREDFOLD_HOME = tmp;

// Deliveries are claimed in the real outbox; only the HTTP hop to the message route is stood in for.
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
let watch: typeof import("../quiet-watch.js");
let wake: typeof import("../child-settle-wake.js");
let ownerSession: typeof import("../todo-owner-session.js");
let detachments: typeof import("../todo-detachments.js");
let registry: typeof import("../../sessions/registry.js");
let background: typeof import("../../sessions/background-work.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  transitions = await import("../transitions.js");
  watch = await import("../quiet-watch.js");
  wake = await import("../child-settle-wake.js");
  ownerSession = await import("../todo-owner-session.js");
  detachments = await import("../todo-detachments.js");
  registry = await import("../../sessions/registry.js");
  background = await import("../../sessions/background-work.js");
  db = (await import("../../shared/db.js")).initDb();
});

const OWNER = "gate-owner";
const WORKER = "gate-worker";
const MIN = 60_000;
let base = Date.now();
let offset = 0;
const deps = {
  isEmployee: (name: string) => name === OWNER || name === WORKER,
  isSystemEmployee: () => false,
  redispatch: vi.fn((_id: string, _reason: string) => ({ status: "executing" as const })),
  now: () => base + offset,
};

beforeEach(() => {
  db.prepare("DELETE FROM work_item_child_settles").run();
  delivered.length = 0;
  deps.redispatch.mockClear();
  background.runtimeActivity.clear();
  base = Date.now();
  offset = 0;
});

afterEach(() => {
  db.prepare("UPDATE work_items SET status = 'cancelled' WHERE status IN ('backlog', 'executing', 'blocked')").run();
});

let counter = 0;

function sessionOn(employee: string, workItemId: string | null, over: { parent?: string } = {}) {
  counter += 1;
  const session = registry.createSession({
    engine: "claude",
    source: "web",
    sourceRef: `web:owner-gate-${counter}`,
    employee,
    ...(over.parent ? { parentSessionId: over.parent } : {}),
  });
  db.prepare("UPDATE sessions SET status = 'idle', work_item_id = ?, work_item_role = ?, last_activity = ? WHERE id = ?")
    .run(workItemId, workItemId ? "execute" : null, new Date(base).toISOString(), session.id);
  return session.id;
}

function executingTodo(assignee: string, parentId?: string) {
  counter += 1;
  const item = store.createWorkItem({ title: `todo ${counter}`, status: "backlog", source: "session", assignee, ...(parentId ? { parentId } : {}) });
  transitions.transition(item.id, "executing", "board-walk");
  return item;
}

/** An executing parent owned by OWNER, created by (and now worked from) OWNER's session S, which delegates a child to WORKER. */
function treeCreatedBy() {
  const parent = executingTodo(OWNER);
  const s = sessionOn(OWNER, parent.id);
  db.prepare("UPDATE work_items SET source_ref = ? WHERE id = ?").run(`session:${s}:gate`, parent.id);
  const child = executingTodo(WORKER, parent.id);
  const worker = sessionOn(WORKER, child.id, { parent: s });
  return { parent: store.getWorkItem(parent.id)!, s, child, worker };
}

function detach(todoId: string, sessionId: string) {
  const result = detachments.detachSessionFromTodo({ todoId, sessionId, by: "operator" });
  expect(result.ok).toBe(true);
}

const deliveries = () => delivered.map((id) => registry.getSessionDelivery(id)!);
const targets = () => deliveries().map((delivery) => delivery.targetSessionId);

describe("T2: the owner session of a Todo is never one detached from it", () => {
  it("resolves the creating session while it is attached, and nothing once it is detached", () => {
    const { parent, s } = treeCreatedBy();
    // Linked to the Todo it works from inside, so it is not found as an outside owner: unlink to read the outside path.
    db.prepare("UPDATE sessions SET work_item_id = NULL, work_item_role = NULL WHERE id = ?").run(s);
    expect(ownerSession.owningEmployeeSession(parent, OWNER)?.id).toBe(s);
    expect(ownerSession.parentOwnerSession(parent, OWNER)?.id).toBe(s);

    db.prepare("UPDATE sessions SET work_item_id = ?, work_item_role = 'execute' WHERE id = ?").run(parent.id, s);
    detach(parent.id, s);

    expect(ownerSession.owningEmployeeSession(parent, OWNER)).toBeUndefined();
    expect(ownerSession.parentOwnerSession(parent, OWNER)).toBeUndefined();
  });

  it("drops a session detached from an ancestor of the Todo", () => {
    const { parent, s } = treeCreatedBy();
    const grandchild = executingTodo(WORKER, store.createWorkItem({ title: "mid", status: "executing", source: "session", assignee: WORKER, parentId: parent.id }).id);
    db.prepare("UPDATE work_items SET source_ref = ? WHERE id = ?").run(`session:${s}:gate-grandchild`, grandchild.id);
    db.prepare("UPDATE sessions SET work_item_id = NULL, work_item_role = NULL WHERE id = ?").run(s);
    expect(ownerSession.owningEmployeeSession(store.getWorkItem(grandchild.id)!, OWNER)?.id).toBe(s);

    db.prepare("UPDATE sessions SET work_item_id = ?, work_item_role = 'execute' WHERE id = ?").run(parent.id, s);
    detach(parent.id, s);

    expect(ownerSession.owningEmployeeSession(store.getWorkItem(grandchild.id)!, OWNER)).toBeUndefined();
  });

  it("does not wake S when a child Todo settles and S was its delegator", () => {
    const { parent, s, child } = treeCreatedBy();
    detach(parent.id, s);

    transitions.transition(child.id, "in_review", "board-walk", { human: true });
    wake.flushChildSettles(parent.id, deps);

    expect(targets()).not.toContain(s);
    // The parent's only worker is gone: it behaves as a Todo that never had one, and an executing one is re-dispatched.
    expect(deps.redispatch).toHaveBeenCalledTimes(1);
    expect(deps.redispatch.mock.calls[0]![0]).toBe(parent.id);
  });

  it("wakes S for the same settle while it is attached", () => {
    const { parent, child, s } = treeCreatedBy();

    transitions.transition(child.id, "in_review", "board-walk", { human: true });
    wake.flushChildSettles(parent.id, deps);

    expect(targets()).toEqual([s]);
  });

  it("gives S no escalation when a child Todo it created goes quiet", () => {
    const { parent, s } = treeCreatedBy();
    detach(parent.id, s);

    offset = 16 * MIN;
    watch.sweepQuietTodos(deps);
    offset = 40 * MIN;
    watch.sweepQuietTodos(deps);

    expect(targets()).not.toContain(s);
    // Likewise the quiet-watch escalation: nobody to tell, so the executing parent is re-dispatched, once.
    expect(deps.redispatch).toHaveBeenCalledTimes(1);
    expect(deps.redispatch.mock.calls[0]![0]).toBe(parent.id);
  });

  // The detach cuts off the delegates S has at that moment; a producer parented to S afterwards is covered by the gate alone.
  it("gives S no escalation for a quiet child whose producer was started under S after the detach", () => {
    const { parent, s } = treeCreatedBy();
    detach(parent.id, s);
    const lateChild = executingTodo(WORKER, parent.id);
    sessionOn(WORKER, lateChild.id, { parent: s });

    offset = 16 * MIN;
    watch.sweepQuietTodos(deps);
    offset = 40 * MIN;
    watch.sweepQuietTodos(deps);

    expect(deliveries().filter((delivery) => delivery.sourceId === lateChild.id).map((delivery) => delivery.targetSessionId)).not.toContain(s);
  });

  it("escalates to S for the same quiet child while it is attached", () => {
    const { s } = treeCreatedBy();

    offset = 16 * MIN;
    watch.sweepQuietTodos(deps);
    offset = 40 * MIN;
    watch.sweepQuietTodos(deps);

    expect(targets()).toContain(s);
  });
});
