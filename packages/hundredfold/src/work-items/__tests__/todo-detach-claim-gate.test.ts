import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-todo-detach-claim-"));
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

// A race hook: the operator detaches the target between the caller choosing it and the claim.
let beforeClaim: ((input: { targetSessionId: string; sourceId: string }) => void) | undefined;
vi.mock("../../sessions/registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/registry.js")>();
  return {
    ...actual,
    claimSessionDelivery: (input: Parameters<typeof actual.claimSessionDelivery>[0]) => {
      beforeClaim?.(input);
      return actual.claimSessionDelivery(input);
    },
  };
});

let store: typeof import("../store.js");
let transitions: typeof import("../transitions.js");
let watch: typeof import("../quiet-watch.js");
let wake: typeof import("../child-settle-wake.js");
let detachments: typeof import("../todo-detachments.js");
let registry: typeof import("../../sessions/registry.js");
let employeeSession: typeof import("../../gateway/todo-employee-session.js");
let handoff: typeof import("../../gateway/delegation-handoff.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  transitions = await import("../transitions.js");
  watch = await import("../quiet-watch.js");
  wake = await import("../child-settle-wake.js");
  detachments = await import("../todo-detachments.js");
  registry = await import("../../sessions/registry.js");
  employeeSession = await import("../../gateway/todo-employee-session.js");
  handoff = await import("../../gateway/delegation-handoff.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);

const OWNER = "claim-owner";
const WORKER = "claim-worker";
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
  beforeClaim = undefined;
  deps.redispatch.mockClear();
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
    sourceRef: `web:claim-gate-${counter}`,
    employee,
    ...(over.parent ? { parentSessionId: over.parent } : {}),
  });
  db.prepare("UPDATE sessions SET status = 'idle', work_item_id = ?, work_item_role = ?, last_activity = ? WHERE id = ?")
    .run(workItemId, workItemId ? "execute" : null, new Date(base).toISOString(), session.id);
  return registry.getSession(session.id)!;
}

function executingTodo(assignee: string, parentId?: string) {
  counter += 1;
  const item = store.createWorkItem({ title: `todo ${counter}`, status: "backlog", source: "session", assignee, ...(parentId ? { parentId } : {}) });
  transitions.transition(item.id, "executing", "board-walk");
  return item;
}

/** A Todo with a worker session on it, and a second session of the same employee to leave attached. */
function todoWithWorker() {
  const item = executingTodo(OWNER);
  const s = sessionOn(OWNER, item.id);
  return { item, s };
}

/** The operator detaches `s` from `todoId`. */
function detach(todoId: string, sessionId: string) {
  expect(detachments.detachSessionFromTodo({ todoId, sessionId, by: "operator" }).ok).toBe(true);
}

/** An open detachment written straight to the table: the race where it lands after a caller chose its target. */
function detachRow(todoId: string, sessionId: string) {
  db.prepare(`INSERT INTO work_item_session_detachments (id, work_item_id, session_id, role, employee, created_at, created_by)
    VALUES (?, ?, ?, 'execute', NULL, ?, 'operator')`).run(`wid_race${counter++}`, todoId, sessionId, new Date().toISOString());
}

function identity(targetSessionId: string, sourceId: string, deliveryKind: string, attempt = deliveryKind) {
  return {
    targetSessionId,
    sourceKind: "work-item" as const,
    sourceId,
    sourceAttempt: attempt,
    sourceOutcome: deliveryKind,
    sourceVersion: 1,
    deliveryKind,
    payload: { message: "hello", displayMessage: "hello" },
  };
}

const KINDS = ["todo-mention", "todo-reply", "todo-agent-reply", "todo-quiet-escalation", "todo-child-settled"];

describe("T3: a work-item claim for a session detached from the Todo", () => {
  it.each(KINDS)("is refused for %s: written dead-lettered todo-detached, claimed false", (kind) => {
    const { item, s } = todoWithWorker();
    detach(item.id, s.id);

    const first = registry.claimSessionDelivery(identity(s.id, item.id, kind));

    expect(first.claimed).toBe(false);
    expect(first.delivery).toMatchObject({ status: "dead_letter", lastError: "todo-detached", targetSessionId: s.id });
    expect(registry.isTodoDetachedRefusal(first.delivery)).toBe(true);
    // The once-only dedupe still holds: the repeat is the same row, and claims nothing.
    const again = registry.claimSessionDelivery(identity(s.id, item.id, kind));
    expect(again.claimed).toBe(false);
    expect(again.delivery.id).toBe(first.delivery.id);
  });

  it("claims the same delivery for a session that is still attached", () => {
    const { item, s } = todoWithWorker();
    const other = sessionOn(OWNER, null);
    detach(item.id, s.id);

    const claim = registry.claimSessionDelivery(identity(other.id, item.id, "todo-mention"));

    expect(claim.claimed).toBe(true);
    expect(claim.delivery.status).toBe("pending");
  });

  it("refuses a Todo below the one the session detached from", () => {
    const { item, s } = todoWithWorker();
    const child = executingTodo(WORKER, item.id);
    const grandchild = executingTodo(WORKER, child.id);
    detach(item.id, s.id);

    for (const todo of [child, grandchild]) {
      expect(registry.claimSessionDelivery(identity(s.id, todo.id, "todo-mention")).claimed).toBe(false);
    }
  });

  it("is not refused above the Todo the session detached from, nor after it re-attached", () => {
    const parent = executingTodo(OWNER);
    const child = executingTodo(WORKER, parent.id);
    const s = sessionOn(WORKER, child.id);
    detach(child.id, s.id);

    expect(registry.claimSessionDelivery(identity(s.id, parent.id, "todo-mention")).claimed).toBe(true);

    const result = detachments.reattachSessionToTodo({ todoId: child.id, sessionId: s.id, by: "operator" });
    expect(result.ok).toBe(true);
    expect(registry.claimSessionDelivery(identity(s.id, child.id, "todo-mention", "after")).claimed).toBe(true);
  });

  it("leaves deliveries that are not from a Todo alone", () => {
    const { item, s } = todoWithWorker();
    detach(item.id, s.id);

    const claim = registry.claimSessionDelivery({ ...identity(s.id, "hb-1", "heartbeat"), sourceKind: "heartbeat" });

    expect(claim.claimed).toBe(true);
    expect(claim.delivery.status).toBe("pending");
  });

  it("does not count refusals against the source cap, nor let one answer for another target", () => {
    const { item, s } = todoWithWorker();
    const other = sessionOn(OWNER, null);
    detach(item.id, s.id);

    for (let n = 0; n < 5; n += 1) {
      const refused = registry.claimSessionDeliveryWithinSourceLimit(identity(s.id, item.id, "todo-agent-reply", `refused-${n}`), 2);
      expect(refused).toMatchObject({ claimed: false, capped: false });
      expect(registry.isTodoDetachedRefusal(refused.delivery)).toBe(true);
    }
    // Five refusals later, real deliveries still go, up to the cap and no further.
    expect(registry.claimSessionDeliveryWithinSourceLimit(identity(other.id, item.id, "todo-agent-reply", "real-1"), 2)).toMatchObject({ claimed: true, capped: false });
    expect(registry.claimSessionDeliveryWithinSourceLimit(identity(other.id, item.id, "todo-agent-reply", "real-2"), 2)).toMatchObject({ claimed: true, capped: false });
    expect(registry.claimSessionDeliveryWithinSourceLimit(identity(other.id, item.id, "todo-agent-reply", "real-3"), 2)).toMatchObject({ claimed: false, capped: true });

    // The refusal row for one target is no receipt for the same source attempt to another.
    const detachedFirst = registry.claimSessionDeliveryWithinSourceLimit(identity(s.id, item.id, "todo-mention", "shared"), 5);
    expect(detachedFirst.claimed).toBe(false);
    expect(registry.claimSessionDeliveryWithinSourceLimit(identity(other.id, item.id, "todo-mention", "shared"), 5)).toMatchObject({ claimed: true, capped: false });
  });
});

describe("T3: every caller treats a refused claim as not delivered", () => {
  it("deliverIntoSession answers false, sends nothing, and says why", () => {
    const { item, s } = todoWithWorker();
    detach(item.id, s.id);
    const input = { from: null, workItemId: item.id, sourceAttempt: "mention:c1", deliveryKind: "todo-mention", message: "m", displayMessage: "m" };

    expect(employeeSession.deliverIntoSession(registry.getSession(s.id)!, input)).toBe(false);
    expect(employeeSession.deliverIntoSessionOutcome(registry.getSession(s.id)!, { ...input, sourceAttempt: "reply:c2", deliveryKind: "todo-reply" })).toBe("detached");
    expect(employeeSession.deliverIntoSessionOutcome(registry.getSession(s.id)!, { ...input, sourceAttempt: "reply:c3", deliveryKind: "todo-agent-reply" }, 3)).toBe("detached");
    expect(delivered).toEqual([]);
  });

  it("deliverIntoSession still delivers to an attached session", () => {
    const { item } = todoWithWorker();
    const other = sessionOn(OWNER, null);
    const input = { from: null, workItemId: item.id, sourceAttempt: "mention:c4", deliveryKind: "todo-mention", message: "m", displayMessage: "m" };

    expect(employeeSession.deliverIntoSessionOutcome(other, input)).toBe("delivered");
    expect(delivered).toHaveLength(1);
  });

  it("the delegation landing sends no brief into a session that detaches before the claim", () => {
    const { item, s } = todoWithWorker();
    const claim = { bind: vi.fn() };
    beforeClaim = ({ targetSessionId, sourceId }) => { if (targetSessionId === s.id) detachRow(sourceId, s.id); };
    // The link is written before the claim, and the claim then meets the detachment.
    db.prepare("UPDATE sessions SET work_item_id = NULL, work_item_role = NULL WHERE id = ?").run(s.id);

    handoff.landInLiveSession({
      workItem: store.getWorkItem(item.id)!, session: registry.getSession(s.id)!, employeeName: OWNER, delegateEmployee: undefined,
      claim: claim as never, actor: "operator", attachments: [], role: "execute", parentSessionId: undefined, brief: "do it", title: "t",
      idempotencyDigest: "digest-1", notListening: false,
    } as never);

    expect(delivered).toEqual([]);
  });

  it("the quiet-watch nudge and escalation record nobody told when the target detached before the claim", () => {
    const parent = executingTodo(OWNER);
    const owner = sessionOn(OWNER, parent.id);
    const child = executingTodo(WORKER, parent.id);
    const worker = sessionOn(WORKER, child.id, { parent: owner.id });
    beforeClaim = ({ targetSessionId, sourceId }) => { if (targetSessionId === worker.id || targetSessionId === owner.id) detachRow(sourceId, targetSessionId); };

    offset = 16 * MIN;
    watch.sweepQuietTodos(deps);
    offset = 40 * MIN;
    watch.sweepQuietTodos(deps);

    expect(delivered).toEqual([]);
    const kinds = db.prepare("SELECT kind, detail FROM work_item_events WHERE work_item_id = ? AND kind LIKE 'quiet_%' ORDER BY created_at, rowid").all(child.id) as Array<{ kind: string; detail: string }>;
    expect(kinds.map((row) => row.kind)).toEqual(["quiet_nudged", "quiet_escalated"]);
    expect(JSON.parse(kinds[0]!.detail)).toMatchObject({ delivered: false, reason: "detached" });
    expect(JSON.parse(kinds[1]!.detail)).toMatchObject({ to: "none" });
  });

  it("child-settle marks the rows detached and wakes nobody when the owner detached before the claim", () => {
    const parent = executingTodo(OWNER);
    const owner = sessionOn(OWNER, parent.id);
    const child = executingTodo(WORKER, parent.id);
    beforeClaim = ({ targetSessionId, sourceId }) => { if (targetSessionId === owner.id) detachRow(sourceId, owner.id); };

    transitions.transition(child.id, "in_review", "board-walk", { human: true });
    wake.flushChildSettles(parent.id, deps);

    expect(delivered).toEqual([]);
    const outcomes = db.prepare("SELECT outcome FROM work_item_child_settles WHERE parent_id = ?").pluck().all(parent.id);
    expect(outcomes).toEqual(["detached"]);
  });
});
