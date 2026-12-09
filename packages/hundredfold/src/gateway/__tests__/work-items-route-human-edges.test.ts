import { describe, it, expect } from "vitest";
import { BLOCKED_NEEDS_COMMENT, BLOCKED_NOTE_RETIRED } from "../../work-items/blocker-comment.js";
import { api, ctx, makeReq, makeRes, operatorHeaders, reg, store, toolHeaders } from "./helpers/work-items-route-harness.js";

/* The board's design contract (design-doc §5/§6) requires the human-only
 * edges transitions.ts already supports: reopening closed work and unblocking.
 * The operator PUT lane carries human authority — it passes human:true,
 * accepts every declared status target, and treats the blocked note as
 * asked-for-after (optional) rather than demanded up front. The agent lane
 * still demands that note; its move matrix is pinned in
 * work-items-route-status-lanes.test.ts. */
describe("PUT /api/work-items/:id/status — the operator human-surface lane (Todos v2 slice 6)", () => {
  it.each([
    // Drag-to-Backlog reopen: closed work loses its closedAt as it comes back.
    ["done", "backlog", { status: "backlog", closedAt: null }],
    ["cancelled", "backlog", { status: "backlog", closedAt: null }],
    // Closed too soon: straight back to review, no detour through backlog.
    ["done", "in_review", { status: "in_review", closedAt: null }],
    ["cancelled", "in_review", { status: "in_review", closedAt: null }],
    ["blocked", "backlog", { status: "backlog" }],
    ["blocked", "in_review", { status: "in_review" }],
    // Resuming stopped work: a manual start from blocked is the operator's.
    ["blocked", "executing", { status: "executing" }],
    // No note: the reason is asked for in the banner after the drop commits.
    ["executing", "blocked", { status: "blocked" }],
  ] as const)("moves %s → %s on the human-only edges", async (from, target, expectedItem) => {
    const item = store.createWorkItem({ title: `Human edge ${from} to ${target}`, status: from });
    const cap = makeRes();
    await api.handleApiRequest(
      makeReq("PUT", `/api/work-items/${item.id}/status`, { status: target }, operatorHeaders),
      cap.res,
      ctx,
    );
    expect(cap.status).toBe(200);
    expect(cap.body.workItem).toMatchObject(expectedItem);
  });

  it("refuses a note on an operator PUT to blocked: the reason is a comment now", async () => {
    const item = store.createWorkItem({ title: "Block with note", status: "executing" });
    const cap = makeRes();
    await api.handleApiRequest(
      makeReq("PUT", `/api/work-items/${item.id}/status`, { status: "blocked", note: "needs owner call" }, operatorHeaders),
      cap.res,
      ctx,
    );
    expect(cap.status).toBe(400);
    expect(cap.body.error).toBe(BLOCKED_NOTE_RETIRED);
    expect(store.getWorkItem(item.id)?.status).toBe("executing");
  });

  it.each([
    ["a truly illegal edge", "in_review", "backlog", [/illegal transition in_review → backlog/]],
    // A declared edge, but a manual start is never from a closed Todo.
    ["a manual start from done", "done", "executing", [/illegal manual transition done → executing/, /declared edges from done are backlog, in_review/, /send it back from in_review/]],
    ["a block from a closed Todo", "cancelled", "blocked", [/illegal transition cancelled → blocked/, /declared edges from cancelled are backlog, in_review/]],
    // The refusal names every status, so the operator can see what was allowed.
    ["an unknown status", "backlog", "paused", [/status must be one of/, /backlog/]],
  ] as const)("still refuses an operator PUT along %s", async (_name, from, target, messages) => {
    const item = store.createWorkItem({ title: `Refused ${from} to ${target}`, status: from });
    const cap = makeRes();
    await api.handleApiRequest(
      makeReq("PUT", `/api/work-items/${item.id}/status`, { status: target }, operatorHeaders),
      cap.res,
      ctx,
    );
    expect(cap.status).toBe(400);
    for (const message of messages) expect(cap.body.error).toMatch(message);
    expect(cap.body.error).not.toMatch(/human surface/);
    expect(store.getWorkItem(item.id)?.status).toBe(from);
  });

  it("records the reopen as a status_change event by the operator, with the closed timestamp cleared", async () => {
    const item = store.createWorkItem({ title: "Reopen audit", status: "done" });
    const cap = makeRes();
    await api.handleApiRequest(
      makeReq("PUT", `/api/work-items/${item.id}/status`, { status: "in_review" }, operatorHeaders),
      cap.res,
      ctx,
    );
    expect(cap.status).toBe(200);
    expect(store.listWorkItemEvents(item.id).at(-1)).toMatchObject({ kind: "status_change", fromStatus: "done", toStatus: "in_review" });
  });

  it("does not hand the reopen to an agent session: closed work stays the operator's", async () => {
    const caller = reg.createSession({ engine: "codex", source: "web", sourceRef: "agent-reopen-pin", employee: "platform-worker" });
    const closed = store.createWorkItem({ title: "Agent cannot reopen", status: "done", assignee: "platform-worker" });
    const cap = makeRes();
    await api.handleApiRequest(
      makeReq("POST", `/api/work-items/${closed.id}/status`, { status: "in_review", note: "reopening" }, toolHeaders(caller.id)),
      cap.res,
      ctx,
    );
    expect(cap.status).toBe(403);
    expect(cap.body.error).toMatch(/reopening closed work is the operator's/);
    expect(store.getWorkItem(closed.id)?.status).toBe("done");
  });

  it("keeps the agent lane demanding a posted blocker to block, which the operator PUT lane does not", async () => {
    const caller = reg.createSession({
      engine: "codex",
      source: "web",
      sourceRef: "agent-lane-pin",
      employee: "platform-worker",
    });
    const owned = store.createWorkItem({ title: "Agent block needs a comment", status: "executing", assignee: "platform-worker" });

    const unexplained = makeRes();
    await api.handleApiRequest(
      makeReq("POST", `/api/work-items/${owned.id}/status`, { status: "blocked" }, toolHeaders(caller.id)),
      unexplained.res,
      ctx,
    );
    expect(unexplained.status).toBe(400);
    expect(unexplained.body.error).toBe(BLOCKED_NEEDS_COMMENT);
    expect(store.getWorkItem(owned.id)?.status).toBe("executing");
  });
});
