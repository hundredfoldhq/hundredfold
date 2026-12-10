import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, linkedAttempt, startDispatchHarness, stopDispatchHarness, workItems } from "./dispatch-assigned-harness.js";

/**
 * PUT /api/work-items/:id/parent will not move a Todo that has a linked session on it, or anywhere in its subtree, under a
 * Todo that session is detached from, at or above the new parent: the refusal is a data-consistency rule, so the operator
 * meets it too (specs/011-todo-session-detach/contracts/http.md).
 */

beforeAll(startDispatchHarness, 60_000);
afterAll(stopDispatchHarness);

const todo = (title: string, parentId?: string) =>
  workItems.createWorkItem({ title, source: "human", status: "executing", assignee: "first-worker", department: "platform", ...(parentId ? { parentId } : {}) });
const reparent = (id: string, parentId: string | null) => call("PUT", `/api/work-items/${id}/parent`, { parentId });
const parentOf = (id: string) => workItems.getWorkItem(id)?.parentId ?? null;

/** A session that was detached from `detachedFrom` and now works `workingOn` (a Todo outside the first one's tree). */
async function sessionDetachedFrom(detachedFrom: string, workingOn: string) {
  const session = linkedAttempt(detachedFrom, "first-worker", "idle", `reparent-detached:${Math.random()}`);
  expect((await call("POST", `/api/work-items/${detachedFrom}/sessions/${session.id}/detach`, { stop: false })).status).toBe(200);
  workItems.linkSession(workingOn, session.id);
  return session;
}

describe("PUT /api/work-items/:id/parent and a session detached above the new parent", () => {
  it("refuses, for the operator, moving a Todo its session works under the Todo that session is detached from", async () => {
    const above = todo("reparent above");
    const moved = todo("reparent moved");
    const session = await sessionDetachedFrom(above.id, moved.id);

    const response = await reparent(moved.id, above.id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "REPARENT_SESSION_DETACHED", workItemId: above.id, sessionId: session.id });
    expect(typeof response.body.error).toBe("string");
    expect(parentOf(moved.id)).toBeNull();
  });

  it("refuses a parent below the Todo it is detached from, and a session working anywhere in the moved subtree", async () => {
    const above = todo("reparent deep above");
    const below = todo("reparent deep below", above.id);
    const moved = todo("reparent deep moved");
    const inside = todo("reparent deep inside", moved.id);
    const session = await sessionDetachedFrom(above.id, inside.id);

    const response = await reparent(moved.id, below.id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "REPARENT_SESSION_DETACHED", workItemId: above.id, sessionId: session.id });
    expect(parentOf(moved.id)).toBeNull();
  });

  it("moves it when the new parent is outside the Todo the session is detached from, and once the session is re-attached", async () => {
    const above = todo("reparent free above");
    const elsewhere = todo("reparent elsewhere");
    const moved = todo("reparent free moved");
    const session = await sessionDetachedFrom(above.id, moved.id);

    expect((await reparent(moved.id, elsewhere.id)).status).toBe(200);
    expect(parentOf(moved.id)).toBe(elsewhere.id);

    // The session still carries `moved`, so it is freed from there before it can re-attach to `above`.
    const { initDb } = await import("../../shared/db.js");
    initDb().prepare("UPDATE sessions SET work_item_id = NULL, work_item_role = NULL WHERE id = ?").run(session.id);
    expect((await call("POST", `/api/work-items/${above.id}/sessions/${session.id}/reattach`, {})).status).toBe(200);
    expect((await reparent(moved.id, above.id)).status).toBe(200);
  });
});
