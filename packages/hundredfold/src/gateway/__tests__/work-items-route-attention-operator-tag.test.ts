import { beforeAll, describe, expect, it, vi } from "vitest";
import { as, call, sessionOf, startParentReviewHarness } from "./review-addressee-harness.js";

/**
 * A blocked Todo that tags the operator is in their attention queue until they answer it, whoever holds it.
 */

let workItems: Awaited<ReturnType<typeof startParentReviewHarness>>["workItems"];
let transition: typeof import("../../work-items/transitions.js").transition;
let comments: typeof import("../../work-items/comments.js");

beforeAll(async () => {
  ({ workItems } = await startParentReviewHarness());
  ({ transition } = await import("../../work-items/transitions.js"));
  comments = await import("../../work-items/comments.js");
}, 60_000);

const queue = async (who = "me") =>
  (await call("GET", `/api/work-items?needsAttentionFor=${who}&limit=200`)).body;
const queued = async (id: string, who = "me"): Promise<boolean> =>
  (await queue(who)).workItems.some((row: { id: string }) => row.id === id);

/** An executing Todo held by an employee, and a session of that employee. */
async function held(title: string) {
  const item = workItems.createWorkItem({ title, status: "backlog", assignee: "owner-dev" });
  transition(item.id, "executing", "operator", { human: true, manual: true });
  const session = await sessionOf("owner-dev");
  return { id: item.id, post: as(session.id) };
}

/** The reported flow: the holder tags someone on the thread, then blocks the Todo and keeps it. */
async function blockedWithTag(title: string, body = "@operator which of the two should ship?", blockKind = "needs_input") {
  const todo = await held(title);
  const comment = await todo.post("POST", `/api/work-items/${todo.id}/comments`, { body });
  const moved = await todo.post("POST", `/api/work-items/${todo.id}/status`, { status: "blocked", blockKind });
  expect(moved.status).toBe(200);
  return { ...todo, commentId: comment.body.comment.id as string };
}

/** A comment as the status route would not let a move rest on, written straight to the thread of a blocked Todo. */
function blockedHolding(title: string, author: string, authorKind: "employee" | "system", body: string) {
  const item = workItems.createWorkItem({ title, status: "blocked", assignee: "owner-dev" });
  comments.addComment({ workItemId: item.id, author, authorKind, body });
  return item.id;
}

describe("a blocked Todo that tags the operator", () => {
  it("is in the operator's queue, still assigned to its holder, after the recovery sweep", async () => {
    const todo = await blockedWithTag("Tagged and kept");
    const { sweepTodoRecovery } = await import("../../work-items/recovery-controller.js");
    sweepTodoRecovery({ mode: "classify-only", rearm: () => ({ unavailable: "test" }) as never });

    const feed = await queue();
    expect(feed.workItems.find((row: { id: string }) => row.id === todo.id))
      .toMatchObject({ assignee: "owner-dev", status: "blocked", attentionLane: "operator" });
    expect(feed.totals.blocked).toBeGreaterThan(0);
  });

  it("is in the search route's queue too", async () => {
    const todo = await blockedWithTag("Tagged and searched");
    const found = await call("GET", "/api/search/work-items?needsAttentionFor=me&limit=200");
    expect(found.body.workItems.map((row: { id: string }) => row.id)).toContain(todo.id);
  });

  it("leaves the queue when the operator replies, and returns when they are tagged again", async () => {
    const todo = await blockedWithTag("Answered");
    expect((await call("POST", `/api/work-items/${todo.id}/comments`, { body: "The first one." })).status).toBe(201);
    expect(await queued(todo.id)).toBe(false);

    await todo.post("POST", `/api/work-items/${todo.id}/comments`, { body: "@Operator one more question." });
    expect(await queued(todo.id)).toBe(true);
  });

  it("leaves the queue when the Todo leaves blocked", async () => {
    const todo = await blockedWithTag("Unblocked by its holder");
    expect(await queued(todo.id)).toBe(true);
    expect((await todo.post("POST", `/api/work-items/${todo.id}/status`, { status: "executing" })).status).toBe(200);
    expect(await queued(todo.id)).toBe(false);
  });

  it("leaves the queue when the comment is deleted", async () => {
    const todo = await blockedWithTag("Tag withdrawn");
    expect(await queued(todo.id)).toBe(true);
    expect((await todo.post("DELETE", `/api/work-items/${todo.id}/comments/${todo.commentId}`)).status).toBe(200);
    expect(await queued(todo.id)).toBe(false);
  });

  it("stays answered when the operator has moved it since the tag", async () => {
    const todo = await blockedWithTag("Sent back by the operator");
    expect(await queued(todo.id)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await call("POST", `/api/work-items/${todo.id}/status`, { status: "executing" })).status).toBe(200);
    // Blocked again without a new tag: the old one was answered by the move.
    transition(todo.id, "blocked", "system", { blockKind: "transient" });
    expect(await queued(todo.id)).toBe(false);
  });

  it("is back in the queue when the operator closed it and undid that, which answers nothing", async () => {
    const todo = await blockedWithTag("Closed by mistake");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const move = (body: Record<string, unknown>) => call("PUT", `/api/work-items/${todo.id}/status`, body);
    for (let slip = 0; slip < 2; slip++) {
      expect((await move({ status: "done" })).status).toBe(200);
      expect(await queued(todo.id)).toBe(false);
      expect((await move({ status: "blocked", undoClose: true })).status).toBe(200);
      expect(await queued(todo.id)).toBe(true);
    }
  });

  it("stays out while it waits on other work, or on an unexpired park", async () => {
    const waiting = await held("Waiting on a sub-task");
    workItems.createWorkItem({ title: "Open sub-task", status: "executing", parentId: waiting.id });
    await waiting.post("POST", `/api/work-items/${waiting.id}/comments`, { body: "@operator waiting on the sub-task." });
    await waiting.post("POST", `/api/work-items/${waiting.id}/status`, { status: "blocked", blockKind: "dependency" });
    expect(await queued(waiting.id)).toBe(false);

    const parked = await held("Parked");
    await parked.post("POST", `/api/work-items/${parked.id}/comments`, { body: "@operator back once the window resets." });
    const moved = await parked.post("POST", `/api/work-items/${parked.id}/status`, {
      status: "blocked", blockKind: "needs_input", parkedUntil: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(moved.status).toBe(200);
    expect(await queued(parked.id)).toBe(false);
  });

  it("is read as the blocker gate reads it: a quoted tag is none, and a board member's counts", async () => {
    const quoted = blockedHolding("Quoted", "owner-dev", "employee", "The docs say to tag `@operator`.");
    const longer = blockedHolding("Another name", "owner-dev", "employee", "Ask @operators-desk.");
    const member = blockedHolding("Member asks", "user:usr_0123456789ab", "system", "@operator may I have access?");
    expect(await queued(quoted)).toBe(false);
    expect(await queued(longer)).toBe(false);
    expect(await queued(member)).toBe(true);
  });

  it("is not put there by the gateway's own notices, which quote other people", () => {
    const notice = blockedHolding("Notice", "child-settle-wake", "system", "- child: blocked\n  note: @operator which one?");
    return expect(queued(notice)).resolves.toBe(false);
  });

  it("does not put the Todo in another employee's queue, or a board member's", async () => {
    const todo = await blockedWithTag("The operator's, not a colleague's");
    expect(await queued(todo.id)).toBe(true);
    expect(await queued(todo.id, "third-dev")).toBe(false);
    expect(await queued(todo.id, "user:usr_0123456789ab")).toBe(false);
  });

  it("is found through the comment and event indexes", async () => {
    const { initDb } = await import("../../shared/db.js");
    const db = initDb();
    const prepare = vi.spyOn(db, "prepare");
    workItems.queryWorkItems({ needsAttentionFor: "coo", needsAttentionOperator: true });
    const sql = prepare.mock.calls.map(([text]) => text).find((text) => text.startsWith("SELECT work_items.*"))!;
    prepare.mockRestore();

    const values = Array.from(sql.match(/\?/g)!, () => null);
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map((row) => row.detail).join("\n");
    expect(plan).toMatch(/SEARCH tag (EXISTS )?USING INDEX idx_wi_comments_item \(work_item_id=\?\)/);
    expect(plan).toMatch(/SEARCH reply USING INDEX idx_wi_comments_item \(work_item_id=\? AND created_at>\?\)/);
    expect(plan).toMatch(/SEARCH move USING INDEX idx_wi_events_item \(work_item_id=\? AND created_at>\?\)/);
    expect(plan).not.toMatch(/SCAN (tag|reply|move)/);
  });
});
