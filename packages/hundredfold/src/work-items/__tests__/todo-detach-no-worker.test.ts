import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-todo-detach-no-worker-"));
process.env.HUNDREDFOLD_HOME = tmp;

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
let detachments: typeof import("../todo-detachments.js");
let controller: typeof import("../recovery-controller.js");
let anomalies: typeof import("../anomaly-detect.js");
let registry: typeof import("../../sessions/registry.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  transitions = await import("../transitions.js");
  watch = await import("../quiet-watch.js");
  detachments = await import("../todo-detachments.js");
  controller = await import("../recovery-controller.js");
  anomalies = await import("../anomaly-detect.js");
  registry = await import("../../sessions/registry.js");
  db = (await import("../../shared/db.js")).initDb();
});

const WORKER = "lone-worker";
const MIN = 60_000;
let base = Date.now();
let offset = 0;
const deps = {
  isEmployee: (name: string) => name === WORKER,
  isSystemEmployee: () => false,
  redispatch: vi.fn((_id: string, _reason: string) => ({ status: "executing" as const })),
  now: () => base + offset,
};

beforeEach(() => {
  delivered.length = 0;
  deps.redispatch.mockClear();
  base = Date.now();
  offset = 0;
});
afterEach(() => {
  db.prepare("UPDATE work_items SET status = 'cancelled' WHERE status IN ('backlog', 'executing', 'blocked')").run();
});

function executingTodo(withWorker: boolean) {
  const item = store.createWorkItem({ title: `lone ${Math.random()}`, status: "backlog", source: "session", assignee: WORKER });
  transitions.transition(item.id, "executing", "board-walk");
  if (!withWorker) return { item };
  const s = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:lone-${Math.random()}`, employee: WORKER });
  db.prepare("UPDATE sessions SET status = 'idle', work_item_id = ?, work_item_role = 'execute', last_activity = ? WHERE id = ?")
    .run(item.id, new Date(base).toISOString(), s.id);
  return { item, s: s.id };
}

describe("US1-A5: the only worker of an executing Todo is detached", () => {
  it("is classified as a Todo with no worker, by the stall check and by recovery, as one that never had one", () => {
    const control = executingTodo(false);
    const detached = executingTodo(true);
    expect(detachments.detachSessionFromTodo({ todoId: detached.item.id, sessionId: detached.s!, by: "operator" }).ok).toBe(true);
    const later = new Date(Date.now() + 6 * 60 * MIN);

    const verdictOf = (id: string) => {
      const { class: cls, lane, reason } = controller.classifyWorkItem(store.getWorkItem(id)!, later);
      return { cls, lane, reason, anomaly: anomalies.detectAnomalyFor(id, later)?.kind };
    };

    expect(verdictOf(detached.item.id)).toEqual(verdictOf(control.item.id));
    expect(verdictOf(detached.item.id).anomaly).toBe("executing-unhanded");
    // The Todo stays executing: detaching moves no status.
    expect(store.getWorkItem(detached.item.id)?.status).toBe("executing");
  });

  it("wakes the detached session about nothing: not the quiet nudge, not the escalation", () => {
    const { item, s } = executingTodo(true);
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s!, by: "operator" });

    offset = 16 * MIN;
    watch.sweepQuietTodos(deps);
    offset = 40 * MIN;
    watch.sweepQuietTodos(deps);

    expect(delivered.map((id) => registry.getSessionDelivery(id)!.targetSessionId)).not.toContain(s);
    const sentToS = db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ? AND status <> 'dead_letter'").pluck().get(s);
    expect(sentToS).toBe(0);
  });

  it("is still nudged while the worker is attached", () => {
    const { s } = executingTodo(true);

    offset = 16 * MIN;
    watch.sweepQuietTodos(deps);

    expect(delivered.map((id) => registry.getSessionDelivery(id)!.targetSessionId)).toContain(s);
  });
});
