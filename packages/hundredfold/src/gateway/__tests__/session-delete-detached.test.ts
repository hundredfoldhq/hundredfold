import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, clearedQueues, emitted, employeeSession, linkedAttempt, registry, startDispatchHarness, stopDispatchHarness, workItems } from "./dispatch-assigned-harness.js";

// A passthrough spy: the tests watch whether anything tore a session's engine down.
vi.mock("../session-interrupt.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../session-interrupt.js")>();
  return { ...actual, killSessionEngines: vi.fn(actual.killSessionEngines) };
});

/**
 * Deleting a session that was detached from a Todo is refused before anything is torn down: the detachment row is the
 * link of record for its spend and history, so its turn keeps running and its queue and row stay (single and bulk).
 */

let interrupt: typeof import("../session-interrupt.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  await startDispatchHarness();
  interrupt = await import("../session-interrupt.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);
afterAll(stopDispatchHarness);

beforeEach(() => {
  vi.mocked(interrupt.killSessionEngines).mockClear();
  clearedQueues.length = 0;
  emitted.length = 0;
});

/** A running session detached from its Todo (stop not requested), with a queued item behind its turn. */
async function runningDetachedSession(title: string) {
  const item = workItems.createWorkItem({ title, source: "human", status: "executing", assignee: "first-worker", department: "platform" });
  const session = linkedAttempt(item.id, "first-worker", "running", `delete-detached:${title}`);
  const detached = await call("POST", `/api/work-items/${item.id}/sessions/${session.id}/detach`, { stop: false });
  expect(detached.status).toBe(200);
  registry.updateSession(session.id, { status: "running" });
  const queueId = `q-${session.id}`;
  db.prepare("INSERT INTO queue_items (id, session_id, session_key, prompt, status, position, created_at) VALUES (?, ?, ?, 'later', 'pending', 1, ?)")
    .run(queueId, session.id, session.sessionKey ?? session.sourceRef ?? session.id, new Date().toISOString());
  return { item, session, queueId };
}

const queueRow = (id: string) => db.prepare("SELECT status FROM queue_items WHERE id = ?").get(id);
const deletedEvents = () => emitted.filter((entry) => entry.event === "session:deleted").map((entry) => (entry.payload as { sessionId: string }).sessionId);

describe("DELETE /api/sessions/:id on a detached session", () => {
  it("answers 409 preserved before tearing anything down: its turn, queue and row are intact", async () => {
    const { session, queueId } = await runningDetachedSession("single delete");

    const response = await call("DELETE", `/api/sessions/${session.id}`);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ preserved: true, sessionId: session.id, workItemId: null });
    expect(interrupt.killSessionEngines).not.toHaveBeenCalled();
    expect(clearedQueues).toEqual([]);
    expect(registry.getSession(session.id)).toMatchObject({ status: "running" });
    expect(queueRow(queueId)).toMatchObject({ status: "pending" });
    expect(deletedEvents()).toEqual([]);
  });

  it("still deletes a session with no detachment row", async () => {
    const plain = employeeSession("first-worker", "delete-detached:plain");

    const response = await call("DELETE", `/api/sessions/${plain.id}`);

    expect(response.status).toBe(200);
    expect(registry.getSession(plain.id)).toBeUndefined();
    expect(deletedEvents()).toEqual([plain.id]);
  });
});

describe("POST /api/sessions/bulk-delete with a detached session", () => {
  it("lists it in preserved, leaves it running, and announces a deletion only for the others", async () => {
    const { session, queueId } = await runningDetachedSession("bulk delete");
    const plain = employeeSession("first-worker", "delete-detached:bulk-plain");

    const response = await call("POST", "/api/sessions/bulk-delete", { ids: [session.id, plain.id] });

    expect(response.status).toBe(200);
    expect(response.body.count).toBe(1);
    expect(response.body.preserved).toEqual([{ sessionId: session.id, workItemId: null }]);
    expect(registry.getSession(plain.id)).toBeUndefined();
    expect(registry.getSession(session.id)).toMatchObject({ status: "running" });
    expect(queueRow(queueId)).toMatchObject({ status: "pending" });
    expect(vi.mocked(interrupt.killSessionEngines).mock.calls.map((args) => args[1].id)).toEqual([plain.id]);
    expect(clearedQueues).not.toContain(session.sessionKey ?? session.sourceRef ?? session.id);
    expect(deletedEvents()).toEqual([plain.id]);
  });
});
