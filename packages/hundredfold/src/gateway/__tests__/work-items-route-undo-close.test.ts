import { describe, expect, it } from "vitest";
import { api, ctx, makeReq, makeRes, operatorHeaders, postBlockerComment, reg, store, toolHeaders } from "./helpers/work-items-route-harness.js";

/* Undo on "moved to Done": the operator's surface alone may take a close back, and the Todo returns to exactly the
 * status that close took it from. */

async function setStatus(method: "PUT" | "POST", id: string, body: Record<string, unknown>, headers = operatorHeaders as Record<string, string>) {
  const cap = makeRes();
  await api.handleApiRequest(makeReq(method, `/api/work-items/${id}/status`, body, headers), cap.res, ctx);
  return { status: cap.status, body: cap.body };
}
const statusOf = (id: string) => store.getWorkItem(id)!.status;

const worker = () => reg.createSession({ engine: "codex", source: "web", sourceRef: `web:undo-${Math.random()}`, employee: "platform-worker" });

describe("PUT|POST /api/work-items/:id/status — undoClose", () => {
  it("puts a Todo closed from in progress back in progress, which an ordinary reopen may not", async () => {
    const item = store.createWorkItem({ title: "Closed too soon", status: "executing" });
    await setStatus("PUT", item.id, { status: "done" });
    expect((await setStatus("PUT", item.id, { status: "executing" })).status).toBe(400);

    const undone = await setStatus("PUT", item.id, { status: "executing", undoClose: true });

    expect(undone).toMatchObject({ status: 200, body: { workItem: { status: "executing" } } });
  });

  it("puts a blocked Todo back with the reason it was blocked for, not the operator's next comment", async () => {
    const item = store.createWorkItem({ title: "Waiting on access", status: "executing" });
    const session = worker();
    const comment = postBlockerComment(item.id, session.id, "Needs access to the billing export. @operator");
    expect((await setStatus("POST", item.id, { status: "blocked" }, toolHeaders(session.id))).status).toBe(200);
    await setStatus("PUT", item.id, { status: "done" });

    expect((await setStatus("PUT", item.id, { status: "blocked", undoClose: true })).status).toBe(200);
    const post = makeRes();
    await api.handleApiRequest(makeReq("POST", `/api/work-items/${item.id}/comments`, { body: "Closed that by mistake" }, operatorHeaders), post.res, ctx);

    const detail = makeRes();
    await api.handleApiRequest(makeReq("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders), detail.res, ctx);
    expect(detail.body.blockReason).toMatchObject({ commentId: comment.id, text: "Needs access to the billing export. @operator" });
  });

  it("refuses an agent, and leaves the Todo done", async () => {
    const item = store.createWorkItem({ title: "Agent undo", status: "in_review" });
    await setStatus("PUT", item.id, { status: "done" });
    const refused = await setStatus("POST", item.id, { status: "in_review", undoClose: true, note: "taking it back" }, toolHeaders(worker().id));
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/operator-surface decision/);
    expect(statusOf(item.id)).toBe("done");
  });

  it("says so when the Todo has moved since", async () => {
    const item = store.createWorkItem({ title: "Moved since", status: "blocked" });
    await setStatus("PUT", item.id, { status: "done" });
    await setStatus("PUT", item.id, { status: "backlog" });
    const refused = await setStatus("PUT", item.id, { status: "blocked", undoClose: true });
    expect(refused).toMatchObject({ status: 400, body: { error: expect.stringMatching(/has moved since it was closed/) } });
    expect(statusOf(item.id)).toBe("backlog");
  });

  it.each(["done", "cancelled"])("refuses undoClose on a move to %s", async (status) => {
    const item = store.createWorkItem({ title: "Wrong way", status: "in_review" });
    expect((await setStatus("PUT", item.id, { status, undoClose: true })).status).toBe(400);
    expect(statusOf(item.id)).toBe("in_review");
  });
});
