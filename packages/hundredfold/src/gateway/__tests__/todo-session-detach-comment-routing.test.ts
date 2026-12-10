import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMentionHarness, mentionTestHome } from "./todo-mentions-harness.js";

/**
 * Gates T2 and T3 on the comment route, and FR-008: a session the operator detached from a Todo hears none of its
 * mentions or replies, and nothing suppressed while it was detached arrives once it is re-attached. The real comment
 * route, routing and outbox; only the HTTP hop from the outbox to the message route is stood in for.
 */
mentionTestHome("hundredfold-todo-detach-comment-routing-");

const delivered = vi.hoisted(() => [] as string[]);
vi.mock("../../sessions/callbacks.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/callbacks.js")>()),
  deliverClaimedSessionDelivery: async (id: string) => {
    delivered.push(id);
    return "accepted" as const;
  },
}));

let h: Awaited<ReturnType<typeof loadMentionHarness>>;
let detachments: typeof import("../../work-items/todo-detachments.js");
let db: import("better-sqlite3").Database;
beforeAll(async () => {
  h = await loadMentionHarness();
  detachments = await import("../../work-items/todo-detachments.js");
  db = (await import("../../shared/db.js")).initDb();
});
beforeEach(() => {
  delivered.length = 0;
});

/** What S was actually sent: its outbox rows that were not given up on. */
const sentTo = (sessionId: string) =>
  db.prepare("SELECT delivery_kind FROM callback_deliveries WHERE target_session_id = ? AND status <> 'dead_letter'").pluck().all(sessionId) as string[];
const refusedFor = (sessionId: string) =>
  db.prepare("SELECT delivery_kind FROM callback_deliveries WHERE target_session_id = ? AND status = 'dead_letter' AND last_error = 'todo-detached'").pluck().all(sessionId) as string[];
const detach = (todoId: string, sessionId: string) => expect(detachments.detachSessionFromTodo({ todoId, sessionId, by: "operator" }).ok).toBe(true);
const commentsOn = (todoId: string) => db.prepare("SELECT body, author_kind FROM work_item_comments WHERE work_item_id = ? ORDER BY created_at, rowid").all(todoId) as Array<{ body: string; author_kind: string }>;

describe("a mention while the session is detached", () => {
  it("does not reach the session, and does not arrive after it is re-attached", async () => {
    const item = h.store.createWorkItem({ title: "mention while detached", status: "executing", assignee: "alpha" });
    const s = h.executing(item.id, "alpha");
    const before = sentTo(s.id).length;
    detach(item.id, s.id);

    await h.comment(item.id, "@alpha please look at this while you are detached");

    expect(sentTo(s.id)).toHaveLength(before);
    expect(h.registry.getSession(s.id)?.workItemId ?? null).toBeNull();
    // Whatever else the mention started, the re-attach brings nothing back to S.
    const reattached = detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    expect(reattached.ok || reattached.code === "REATTACH_CONFLICT").toBe(true);
    expect(sentTo(s.id)).toHaveLength(before);
    expect(h.registry.getMessages(s.id).filter((message) => message.content.includes("while you are detached"))).toEqual([]);
  });

  it("still reaches the session of the same employee that was never detached", async () => {
    const item = h.store.createWorkItem({ title: "mention control", status: "executing", assignee: "alpha" });
    const s = h.executing(item.id, "alpha");

    await h.comment(item.id, "@alpha attached session here");

    expect(sentTo(s.id)).toContain("todo-mention");
  });
});

describe("a reply to a comment the detached session wrote", () => {
  it("is refused at the claim, posts no cap notice, and stays refused after the re-attach", async () => {
    const item = h.store.createWorkItem({ title: "reply while detached", status: "executing", assignee: "alpha" });
    const s = h.executing(item.id, "alpha");
    const asked = await h.comment(item.id, "which of the two should I pick?", { as: s.id });
    detach(item.id, s.id);
    const commentsBefore = commentsOn(item.id).length;

    await h.comment(item.id, "pick the first", { parentCommentId: asked.id });

    expect(sentTo(s.id).filter((kind) => kind === "todo-reply")).toEqual([]);
    expect(refusedFor(s.id)).toContain("todo-reply");
    // The thread did not claim the cap was reached for a reply nobody could take.
    expect(commentsOn(item.id).slice(commentsBefore).map((comment) => comment.author_kind)).toEqual(["operator"]);

    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" }).ok).toBe(true);
    expect(sentTo(s.id).filter((kind) => kind === "todo-reply")).toEqual([]);
  });

  it("is delivered to the same session while it is attached", async () => {
    const item = h.store.createWorkItem({ title: "reply control", status: "executing", assignee: "alpha" });
    const s = h.executing(item.id, "alpha");
    const asked = await h.comment(item.id, "which of the two should I pick?", { as: s.id });

    await h.comment(item.id, "pick the first", { parentCommentId: asked.id });

    expect(sentTo(s.id)).toContain("todo-reply");
  });
});

describe("a detached reviewer", () => {
  it("is no longer one of the Todo's sessions, and hears no reply", async () => {
    const item = h.store.createWorkItem({ title: "detached reviewer", status: "in_review", assignee: "alpha" });
    const reviewer = h.employeeSession("bravo", "review");
    h.store.linkSession(item.id, reviewer.id, null, "review");
    h.registry.updateSession(reviewer.id, { status: "idle" });
    const verdict = await h.comment(item.id, "Pass: nothing to fix", { as: reviewer.id });
    expect(h.registry.listSessionsByWorkItem(item.id).map((session) => session.id)).toContain(reviewer.id);

    detach(item.id, reviewer.id);
    await h.comment(item.id, "thanks, merging", { parentCommentId: verdict.id });

    // Nothing the Todo derives from its sessions (status, runs, the self-review ban's linked set) sees it now.
    expect(h.registry.listSessionsByWorkItem(item.id).map((session) => session.id)).not.toContain(reviewer.id);
    expect(sentTo(reviewer.id).filter((kind) => kind === "todo-reply")).toEqual([]);
    // Its own comment is history, and stays.
    expect(commentsOn(item.id).map((comment) => comment.body)).toContain("Pass: nothing to fix");
  });
});
