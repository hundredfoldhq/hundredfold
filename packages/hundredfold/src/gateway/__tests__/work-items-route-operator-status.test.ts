import { describe, it, expect } from "vitest";
import { BLOCKED_NOTE_RETIRED } from "../../work-items/blocker-comment.js";
import { api, ctx, makeReq, makeRes, operatorHeaders, reg, store, toolHeaders } from "./helpers/work-items-route-harness.js";

describe("PUT/POST /api/work-items/:id/status — the operator authority lane", () => {
  // Every declared edge the operator drives, with the audit event each one must
  // leave behind. The cancellation rows also cover the archive lane, which has
  // to carry the same human authority the PUT lane carries for every other
  // sticky exit (Stage-A review F2).
  it.each([
    ["backlog", "executing", { fromStatus: "backlog", toStatus: "executing", actor: "operator" }],
    ["backlog+assignee", "executing", { fromStatus: "backlog", toStatus: "executing", actor: "operator" }],
    ["backlog", "cancelled", { kind: "status_change", fromStatus: "backlog", toStatus: "cancelled", actor: "operator" }],
    ["backlog+assignee", "cancelled", { kind: "status_change", fromStatus: "backlog", toStatus: "cancelled", actor: "operator" }],
    ["executing", "cancelled", { kind: "status_change", fromStatus: "executing", toStatus: "cancelled", actor: "operator" }],
    ["in_review", "cancelled", { kind: "status_change", fromStatus: "in_review", toStatus: "cancelled", actor: "operator" }],
    ["blocked", "cancelled", { kind: "status_change", fromStatus: "blocked", toStatus: "cancelled", actor: "operator" }],
  ] as const)("round-trips an authenticated operator PUT from %s to %s", async (from, to, expectedEvent) => {
    // "backlog+assignee" is what `assigned` used to be: backlog, owned by someone.
    const owned = from === "backlog+assignee";
    const item = store.createWorkItem({
      title: `Operator ${from} to ${to}`,
      status: owned ? "backlog" : from,
      ...(owned ? { assignee: "platform-worker" } : {}),
    });
    const cap = makeRes();

    await api.handleApiRequest(
      makeReq("PUT", `/api/work-items/${item.id}/status`, { status: to }, operatorHeaders),
      cap.res,
      ctx,
    );

    expect(cap.status).toBe(200);
    expect(cap.body.workItem.status).toBe(to);
    expect(store.listWorkItemEvents(item.id).at(-1)).toMatchObject(expectedEvent);
  });

  // The `actor` filter on a todo-status Workflow trigger is only an authority
  // boundary if the operator string is exclusive to the operator surface. An
  // employee session moving the SAME Todo the SAME way must never record it.
  it("stamps an employee session's identical transition as session:<id>, never as the operator", async () => {
    const item = store.createWorkItem({ title: "Employee start", status: "backlog", assignee: "platform-worker" });
    const caller = reg.createSession({ engine: "codex", source: "web", sourceRef: "web:employee-actor", employee: "platform-worker" });
    store.linkSession(item.id, caller.id);
    const cap = makeRes();

    await api.handleApiRequest(
      makeReq("POST", `/api/work-items/${item.id}/status`, { status: "executing" }, toolHeaders(caller.id)),
      cap.res,
      ctx,
    );

    expect([cap.status, cap.body]).toEqual([200, expect.anything()]);
    expect(store.listWorkItemEvents(item.id).at(-1)).toMatchObject({
      toStatus: "executing",
      actor: `session:${caller.id}`,
    });
  });

  it("keeps done → cancelled rejected (no declared edge, even for the operator)", async () => {
    const item = store.createWorkItem({ title: "Already done", status: "done" });
    const cap = makeRes();

    await api.handleApiRequest(
      makeReq("PUT", `/api/work-items/${item.id}/status`, { status: "cancelled" }, operatorHeaders),
      cap.res,
      ctx,
    );

    expect([400, 403]).toContain(cap.status);
    expect(cap.body.error).toMatch(/illegal transition|human.*decision/i);
    expect(store.getWorkItem(item.id)?.status).toBe("done");
  });

  it("refuses a note on a same-status blocked PUT and writes nothing: the reason is a comment now", async () => {
    const item = store.createWorkItem({ title: "Reasonless blocked", status: "blocked" });
    const before = store.getWorkItem(item.id)!.version;
    const events = store.listWorkItemEvents(item.id).length;
    const cap = makeRes();

    await api.handleApiRequest(
      makeReq("PUT", `/api/work-items/${item.id}/status`, { status: "blocked", note: "Waiting on vendor keys" }, operatorHeaders),
      cap.res,
      ctx,
    );

    expect(cap.status).toBe(400);
    expect(cap.body.error).toBe(BLOCKED_NOTE_RETIRED);
    expect(store.listWorkItemEvents(item.id)).toHaveLength(events);
    expect(store.getWorkItem(item.id)!.version).toBe(before);
  });

  it("keeps a same-status operator PUT WITHOUT a note a plain no-op", async () => {
    const item = store.createWorkItem({ title: "No-op blocked", status: "blocked" });
    const events = store.listWorkItemEvents(item.id).length;
    const cap = makeRes();

    await api.handleApiRequest(
      makeReq("PUT", `/api/work-items/${item.id}/status`, { status: "blocked" }, operatorHeaders),
      cap.res,
      ctx,
    );

    expect(cap.status).toBe(200);
    expect(store.listWorkItemEvents(item.id).length).toBe(events);
  });
});
