import { describe, it, expect } from "vitest";
import { initDb } from "../../shared/db.js";
import { BLOCKED_NEEDS_COMMENT, BLOCKED_NOTE_RETIRED, BLOCKER_COMMENT_WINDOW_MS } from "../../work-items/blocker-comment.js";
import { listComments, tombstoneComment } from "../../work-items/comments.js";
import { transition } from "../../work-items/transitions.js";
import { api, ctx, makeReq, makeRes, operatorHeaders, postBlockerComment, reg, store, toolHeaders } from "./helpers/work-items-route-harness.js";

/* A move to blocked rests on a comment its mover posted first, not on a note
 * riding with the status call. The route refuses the note, requires the
 * comment from the agent lane, and records which comment the move stood on. */

let n = 0;
const session = (employee = "platform-worker") => reg.createSession({ engine: "codex", source: "web", sourceRef: `block-comment-${++n}`, employee });
const todo = (status: "executing" | "backlog" | "in_review" = "executing") => store.createWorkItem({ title: `block comment ${++n}`, status, assignee: "platform-worker" });

async function call(method: string, path: string, body: unknown, headers: Record<string, string>) {
  const cap = makeRes();
  await api.handleApiRequest(makeReq(method, path, body, headers), cap.res, ctx);
  return cap;
}
const status = (id: string, body: unknown, headers: Record<string, string>, method = "POST") => call(method, `/api/work-items/${id}/status`, body, headers);
const lastMove = (id: string) => store.listWorkItemEvents(id).filter((e) => e.kind === "status_change").at(-1)!;

describe("a note on a move to blocked", () => {
  it.each([
    ["the agent lane", "POST"],
    ["the operator lane", "PUT"],
  ])("is refused on %s with the comment-first instruction, and the Todo stays put", async (_label, method) => {
    const item = todo();
    const mover = session();
    postBlockerComment(item.id, mover.id);
    const headers = method === "PUT" ? operatorHeaders : toolHeaders(mover.id);
    const cap = await status(item.id, { status: "blocked", note: "waiting on the vendor" }, headers, method);
    expect([cap.status, cap.body.error]).toEqual([400, BLOCKED_NOTE_RETIRED]);
    expect(store.getWorkItem(item.id)?.status).toBe("executing");
  });

  it("is still taken as before on every other move: an in_review note is posted as a comment, an executing send-back note too", async () => {
    const item = todo();
    const worker = session();
    const handoff = await status(item.id, { status: "in_review", note: "Opened the change." }, toolHeaders(worker.id));
    expect(handoff.status).toBe(200);
    expect(listComments(item.id).comments.map((c) => c.body)).toContain("Opened the change.");
    expect(lastMove(item.id).detail).toMatchObject({ note: "Opened the change." });

    const back = await status(item.id, { status: "executing", note: "Please rework the tests." }, operatorHeaders, "PUT");
    expect(back.status).toBe(200);
    expect(lastMove(item.id).detail).toMatchObject({ note: "Please rework the tests." });
  });
});

describe("the agent lane moving to blocked", () => {
  it.each(["needs_input", "capability", "transient", "dependency", undefined])("is refused without a comment of its own, blockKind %s", async (blockKind) => {
    const item = todo();
    const cap = await status(item.id, { status: "blocked", ...(blockKind ? { blockKind } : {}) }, toolHeaders(session().id));
    expect([cap.status, cap.body.error]).toEqual([400, BLOCKED_NEEDS_COMMENT]);
    expect(store.getWorkItem(item.id)?.status).toBe("executing");
  });

  it("goes through with a comment of its own, and the move records which comment it stood on", async () => {
    const item = todo();
    const mover = session();
    postBlockerComment(item.id, mover.id, "Need the vendor key from ops; recommend asking them today.");
    const posted = listComments(item.id).comments.at(-1)!;

    const cap = await status(item.id, { status: "blocked" }, toolHeaders(mover.id));
    expect([cap.status, cap.body.workItem?.status]).toEqual([200, "blocked"]);
    const detail = lastMove(item.id).detail!;
    expect(detail.blockerCommentId).toBe(posted.id);
    expect(detail).not.toHaveProperty("note");

    const read = await call("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders);
    expect(read.body.blockReason).toMatchObject({ text: posted.body, source: "comment", commentId: posted.id, actor: "platform-worker", at: posted.createdAt });
  });

  it("counts a comment written from another session of the same employee, and the newest of several", async () => {
    const item = todo();
    const earlier = session();
    const mover = session();
    postBlockerComment(item.id, earlier.id, "first draft of the blocker");
    postBlockerComment(item.id, earlier.id, "final blocker text");
    const newest = listComments(item.id).comments.at(-1)!;
    const cap = await status(item.id, { status: "blocked" }, toolHeaders(mover.id));
    expect(cap.status).toBe(200);
    expect(lastMove(item.id).detail?.blockerCommentId).toBe(newest.id);
  });

  it("does not count a comment by someone else", async () => {
    const item = todo();
    postBlockerComment(item.id, session("solo-worker").id);
    const cap = await status(item.id, { status: "blocked" }, toolHeaders(session().id));
    expect([cap.status, cap.body.error]).toEqual([400, BLOCKED_NEEDS_COMMENT]);
  });

  it("does not count the operator's comment either", async () => {
    const item = todo();
    await call("POST", `/api/work-items/${item.id}/comments`, { body: "operator says hi" }, operatorHeaders);
    const cap = await status(item.id, { status: "blocked" }, toolHeaders(session().id));
    expect(cap.status).toBe(400);
  });

  it("does not count a comment written before the Todo's last status change", async () => {
    const item = todo("backlog");
    const mover = session();
    postBlockerComment(item.id, mover.id, "a blocker from an earlier stop");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await status(item.id, { status: "executing" }, toolHeaders(mover.id))).status).toBe(200);
    const cap = await status(item.id, { status: "blocked" }, toolHeaders(mover.id));
    expect([cap.status, cap.body.error]).toEqual([400, BLOCKED_NEEDS_COMMENT]);
    expect(store.getWorkItem(item.id)?.status).toBe("executing");
  });

  it("does not count the summary its own move to review was posted as, even though it lands just after that move", async () => {
    const item = todo();
    const mover = session();
    const handoff = await status(item.id, { status: "in_review", note: "Summary of the work, see the pull request." }, toolHeaders(mover.id));
    expect(handoff.status).toBe(200);
    expect(listComments(item.id).comments.map((c) => c.body)).toContain("Summary of the work, see the pull request.");

    const cap = await status(item.id, { status: "blocked", blockKind: "needs_input" }, toolHeaders(mover.id));
    expect([cap.status, cap.body.error]).toEqual([400, BLOCKED_NEEDS_COMMENT]);
    expect(store.getWorkItem(item.id)?.status).toBe("in_review");

    postBlockerComment(item.id, mover.id, "A real blocker, written after the hand-off.");
    expect((await status(item.id, { status: "blocked" }, toolHeaders(mover.id))).status).toBe(200);
  });

  it("does not count a deleted comment", async () => {
    const item = todo();
    const mover = session();
    const posted = postBlockerComment(item.id, mover.id);
    tombstoneComment(posted.id, { author: "platform-worker", authorKind: "employee", operator: false });
    const cap = await status(item.id, { status: "blocked" }, toolHeaders(mover.id));
    expect(cap.status).toBe(400);
  });

  it("needs no comment to restate a stop already in place", async () => {
    const item = store.createWorkItem({ title: "already blocked", status: "blocked", assignee: "platform-worker" });
    const cap = await status(item.id, { status: "blocked" }, toolHeaders(session().id));
    expect(cap.status).toBe(200);
  });
});

describe("the operator lane moving to blocked", () => {
  it("needs no comment and records none when the operator has written none", async () => {
    const item = todo();
    const cap = await status(item.id, { status: "blocked" }, operatorHeaders, "PUT");
    expect([cap.status, cap.body.workItem?.status]).toEqual([200, "blocked"]);
    expect(lastMove(item.id).detail).not.toHaveProperty("blockerCommentId");
    const read = await call("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders);
    expect(read.body.blockReason).toBeNull();
  });

  it("records the operator's own comment when there is one", async () => {
    const item = todo();
    const posted = await call("POST", `/api/work-items/${item.id}/comments`, { body: "Parking this until legal replies." }, operatorHeaders);
    expect(posted.status).toBe(201);
    const cap = await status(item.id, { status: "blocked" }, operatorHeaders, "PUT");
    expect(cap.status).toBe(200);
    expect(lastMove(item.id).detail?.blockerCommentId).toBe(listComments(item.id).comments.at(-1)!.id);
  });
});

describe("how old a blocker comment may be", () => {
  const age = (commentId: string, ms: number) =>
    initDb().prepare("UPDATE work_item_comments SET created_at = ? WHERE id = ?").run(new Date(Date.now() - ms).toISOString(), commentId);

  it("refuses an agent whose only comment since the last move is older than the window", async () => {
    const item = todo();
    const mover = session();
    const plan = postBlockerComment(item.id, mover.id, "Starting: port the exporter first.");
    age(plan.id, BLOCKER_COMMENT_WINDOW_MS + 60_000);
    const cap = await status(item.id, { status: "blocked" }, toolHeaders(mover.id));
    expect([cap.status, cap.body.error]).toEqual([400, BLOCKED_NEEDS_COMMENT]);
  });

  it("does not link the operator's stale comment as the reason for a stop made now", async () => {
    const item = todo();
    await call("POST", `/api/work-items/${item.id}/comments`, { body: "@platform-worker looks good, go ahead." }, operatorHeaders);
    age(listComments(item.id).comments.at(-1)!.id, BLOCKER_COMMENT_WINDOW_MS + 60_000);
    expect((await status(item.id, { status: "blocked" }, operatorHeaders, "PUT")).status).toBe(200);
    expect(lastMove(item.id).detail).not.toHaveProperty("blockerCommentId");
    const read = await call("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders);
    expect(read.body.blockReason).toBeNull();
  });
});

describe("the operator blocking from the web, then writing the reason", () => {
  it("reads the comment written straight after the move as the reason, on the detail and the batch read", async () => {
    const item = todo();
    expect((await status(item.id, { status: "blocked" }, operatorHeaders, "PUT")).status).toBe(200);
    expect(lastMove(item.id).detail).toMatchObject({ blockerFollows: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await call("POST", `/api/work-items/${item.id}/comments`, { body: "Waiting on the vendor key." }, operatorHeaders)).status).toBe(201);
    const posted = listComments(item.id).comments.at(-1)!;

    const read = await call("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders);
    expect(read.body.blockReason).toMatchObject({ text: "Waiting on the vendor key.", source: "comment", commentId: posted.id, actor: "operator" });
    const batch = await call("GET", `/api/work-items?ids=${item.id}`, undefined, operatorHeaders);
    expect(batch.body.workItems[0].blockReason).toMatchObject({ commentId: posted.id });
  });

  it("prefers that comment over an earlier one the move linked, and falls back to the link when none follows", async () => {
    const item = todo();
    await call("POST", `/api/work-items/${item.id}/comments`, { body: "Parking this until legal replies." }, operatorHeaders);
    const earlier = listComments(item.id).comments.at(-1)!;
    expect((await status(item.id, { status: "blocked" }, operatorHeaders, "PUT")).status).toBe(200);
    expect((await call("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders)).body.blockReason).toMatchObject({ commentId: earlier.id });

    await new Promise((resolve) => setTimeout(resolve, 5));
    await call("POST", `/api/work-items/${item.id}/comments`, { body: "Legal replied: need the signed NDA first." }, operatorHeaders);
    const after = listComments(item.id).comments.at(-1)!;
    expect((await call("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders)).body.blockReason).toMatchObject({ commentId: after.id });
  });

  it("does not take an agent's comment written after the operator's move as the operator's reason", async () => {
    const item = todo();
    expect((await status(item.id, { status: "blocked" }, operatorHeaders, "PUT")).status).toBe(200);
    postBlockerComment(item.id, session().id, "Acknowledged, pausing.");
    expect((await call("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders)).body.blockReason).toBeNull();
  });
});

describe("a remote connector with the operator's standing moving to blocked", () => {
  const connector = () => reg.createSession({ engine: "codex", source: "remote-mcp", sourceRef: `remote-mcp:block-${++n}@example.com` });

  it("links its own comment, written as its session, and does not wait for a later one", async () => {
    const item = todo();
    const remote = connector();
    postBlockerComment(item.id, remote.id, "Waiting on the signed contract.");
    const own = listComments(item.id).comments.at(-1)!;
    expect((await status(item.id, { status: "blocked" }, toolHeaders(remote.id))).status).toBe(200);
    expect(lastMove(item.id).detail?.blockerCommentId).toBe(own.id);
    expect(lastMove(item.id).detail).not.toHaveProperty("blockerFollows");
    expect((await call("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders)).body.blockReason).toMatchObject({ commentId: own.id });
  });
});

describe("the Todo detail's blockReason", () => {
  it("is null for a Todo that is not blocked", async () => {
    const read = await call("GET", `/api/work-items/${todo().id}`, undefined, operatorHeaders);
    expect(read.body.blockReason).toBeNull();
  });

  it("is null once the blocker comment is deleted", async () => {
    const item = todo();
    const mover = session();
    const posted = postBlockerComment(item.id, mover.id);
    await status(item.id, { status: "blocked" }, toolHeaders(mover.id));
    tombstoneComment(posted.id, { author: "platform-worker", authorKind: "employee", operator: false });
    const read = await call("GET", `/api/work-items/${item.id}`, undefined, operatorHeaders);
    expect(read.body.blockReason).toBeNull();
  });
});

describe("the batch read's blockReason (board cards and the needs-you view)", () => {
  it("carries the blocker comment for a blocked Todo, the stored note for a legacy stop, and null for the rest", async () => {
    const mover = session();
    const onComment = todo();
    const posted = postBlockerComment(onComment.id, mover.id, "Need the vendor key; asked ops.");
    await status(onComment.id, { status: "blocked" }, toolHeaders(mover.id));

    const legacy = store.createWorkItem({ title: "legacy block", status: "executing", assignee: "platform-worker" });
    transition(legacy.id, "blocked", "operator", { human: true, detail: { note: "Waiting on the old process." } });
    const open = todo();

    const read = await call("GET", `/api/work-items?ids=${onComment.id},${legacy.id},${open.id}`, undefined, operatorHeaders);
    expect(read.status).toBe(200);
    const byId = Object.fromEntries((read.body.workItems as Array<{ workItem: { id: string }; blockReason: unknown }>).map((row) => [row.workItem.id, row.blockReason]));
    expect(byId[onComment.id]).toMatchObject({ text: posted.body, source: "comment", commentId: posted.id, actor: "platform-worker" });
    expect(byId[legacy.id]).toMatchObject({ text: "Waiting on the old process.", source: "note" });
    expect(byId[open.id]).toBeNull();
  });
});
