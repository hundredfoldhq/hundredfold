import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-undo-close-"));

let store: typeof import("../store.js");
let blocks: typeof import("../blocks.js");
let stopCause: typeof import("../stop-cause.js");
let eventLog: typeof import("../event-log.js");
let relations: typeof import("../relations.js");
let waits: typeof import("../dependency-wait.js");
let recovery: typeof import("../recovery-controller.js");
let comments: typeof import("../comments.js");
let blockers: typeof import("../blocker-comment.js");
let settleMessage: typeof import("../child-settle-message.js");
let childSettles: typeof import("../child-settles.js");
let transition: typeof import("../transitions.js").transition;
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  blocks = await import("../blocks.js");
  stopCause = await import("../stop-cause.js");
  eventLog = await import("../event-log.js");
  relations = await import("../relations.js");
  waits = await import("../dependency-wait.js");
  recovery = await import("../recovery-controller.js");
  comments = await import("../comments.js");
  blockers = await import("../blocker-comment.js");
  settleMessage = await import("../child-settle-message.js");
  childSettles = await import("../child-settles.js");
  ({ transition } = await import("../transitions.js"));
  db = (await import("../../shared/db.js")).initDb();
});

type Status = import("../store.js").WorkItemStatus;
const todo = (status: Status, parentId?: string) =>
  store.createWorkItem({ title: `a ${status} Todo`, status, source: "session", assignee: "tree-worker", ...(parentId ? { parentId } : {}) });
const statusOf = (id: string) => store.getWorkItem(id)!.status;
const close = (id: string, cascade = false) => transition(id, "done", "operator", { human: true, manual: true, cascade });
const undo = (id: string, to: Status) => transition(id, to, "operator", { human: true, manual: true, undoClose: true });

describe("undoing a close", () => {
  it.each(["backlog", "executing", "in_review", "blocked"] as const)("returns a Todo closed from %s there, open again and with no review round counted", (from) => {
    const item = todo(from);
    const closed = close(item.id);
    const undone = undo(item.id, from);
    expect(undone.item).toMatchObject({ status: from, closedAt: null, rounds: 0 });
    expect(undone.event).toMatchObject({ fromStatus: "done", toStatus: from, detail: { undoneClose: closed.event!.id } });
  });

  it("brings back the block's history, its park and what would end it", () => {
    const item = todo("executing");
    const parkedUntil = new Date(Date.now() + 3_600_000).toISOString();
    const cause = { parkedUntil, unblockHint: { what: "approve the spend", who: "finance" } };
    transition(item.id, "blocked", "session:abc", { blockKind: "capability" });
    transition(item.id, "executing", "session:abc", {});
    transition(item.id, "blocked", "session:abc", { blockKind: "capability", stopCause: cause });
    const before = blocks.readStoredBlock(db, item.id);
    expect(before).toMatchObject({ kind: "capability", recurrences: 1 });

    close(item.id);
    expect(blocks.readStoredBlock(db, item.id)).toBeUndefined();
    undo(item.id, "blocked");

    expect(blocks.readStoredBlock(db, item.id)).toEqual(before);
    expect(stopCause.readStopCause(db, item.id)).toEqual(cause);
  });

  it("leaves a stop the reconciler derived one it may clear, and one a caller declared one it may not", () => {
    const derived = todo("executing");
    transition(derived.id, "blocked", "reconciler", { blockKind: "transient", detail: { declared: false } });
    const declared = todo("executing");
    transition(declared.id, "blocked", "session:abc", {});
    for (const item of [derived, declared]) {
      close(item.id);
      undo(item.id, "blocked");
    }
    expect(eventLog.isBlockDeclared(derived.id)).toBe(false);
    expect(eventLog.isBlockDeclared(declared.id)).toBe(true);
  });

  it("leaves the session that put a Todo to work the one that did, and a review bounce a bounce", () => {
    const started = todo("backlog");
    transition(started.id, "executing", "session:abc", { agent: true });
    const bounced = todo("in_review");
    transition(bounced.id, "executing", "operator", { human: true, manual: true });
    for (const item of [started, bounced]) {
      close(item.id);
      undo(item.id, "executing");
    }
    expect(eventLog.latestExecutingMove(started.id)).toMatchObject({ sessionId: "abc" });
    expect(eventLog.isReviewBounceDeclared(bounced.id)).toBe(true);
    expect(store.getWorkItem(bounced.id)!.rounds).toBe(1);
  });

  it("keeps an escalated block the operator's, even while work it depends on is open", () => {
    const blocker = todo("executing");
    const item = todo("executing");
    relations.addRelation(blocker.id, item.id, "blocks", "operator");
    for (let round = 0; round < 3; round++) {
      transition(item.id, "blocked", "session:abc", { blockKind: "dependency" });
      if (round < 2) transition(item.id, "executing", "session:abc", {});
    }
    expect(waits.isDependencyWait(item.id)).toBe(false);
    close(item.id);
    undo(item.id, "blocked");
    expect(waits.isDependencyWait(item.id)).toBe(false);
  });

  it("changes neither when the Todo was last decided about nor when it was put to work", async () => {
    const item = todo("backlog");
    transition(item.id, "executing", "operator", { human: true, manual: true });
    const read = () => [eventLog.latestEvidenceFloorAt(item.id), recovery.attemptActivity(item.id).executingSince];
    const before = read();
    await new Promise((resolve) => setTimeout(resolve, 3));
    close(item.id);
    undo(item.id, "executing");
    expect(before).toEqual([expect.any(String), expect.any(String)]);
    expect(read()).toEqual(before);
  });

  it("leaves a blocker posted before the close one the next move to blocked may rest on", async () => {
    const item = todo("executing");
    const said = comments.addComment({ workItemId: item.id, body: "Needs the vendor key.", author: "tree-worker", authorKind: "employee" });
    await new Promise((resolve) => setTimeout(resolve, 3));
    close(item.id);
    undo(item.id, "executing");
    expect(blockers.blockerCommentFor(item.id, { employee: "tree-worker" })?.id).toBe(said.id);
  });

  it("is refused to any status but the one the close took the Todo from", () => {
    const item = todo("executing");
    close(item.id);
    expect(() => undo(item.id, "blocked")).toThrow(/was closed from executing/);
    expect(statusOf(item.id)).toBe("done");
  });

  it("is refused once the Todo has moved since", () => {
    const item = todo("executing");
    close(item.id);
    transition(item.id, "backlog", "operator", { human: true });
    expect(() => undo(item.id, "executing")).toThrow(/has moved since it was closed/);
    expect(statusOf(item.id)).toBe("backlog");
  });

  it("is refused without the operator's authority, and opens no other way to in progress", () => {
    const item = todo("executing");
    close(item.id);
    expect(() => transition(item.id, "executing", "session:abc", { agent: true, undoClose: true })).toThrow(/human decision/);
    expect(() => transition(item.id, "executing", "operator", { human: true })).toThrow(/illegal transition/);
    expect(statusOf(item.id)).toBe("done");
  });
});

describe("undoing a cascade close", () => {
  it("reopens every sub-Todo it closed, each where it was, and none that was closed already", () => {
    const top = todo("in_review");
    const mid = todo("blocked", top.id);
    const leaf = todo("executing", mid.id);
    const already = todo("in_review", top.id);
    close(already.id);
    close(top.id, true);
    expect([top, mid, leaf].map((item) => statusOf(item.id))).toEqual(["done", "done", "done"]);

    undo(top.id, "in_review");

    expect([top, mid, leaf, already].map((item) => statusOf(item.id))).toEqual(["in_review", "blocked", "executing", "done"]);
  });

  it("leaves sub-Todos an earlier close took, when the close undone took none", () => {
    const top = todo("in_review");
    const kid = todo("executing", top.id);
    close(top.id, true);
    transition(top.id, "in_review", "operator", { human: true });
    close(top.id);
    undo(top.id, "in_review");
    expect(statusOf(kid.id)).toBe("done");
  });

  it("leaves a sub-Todo that was reopened and closed again on its own", () => {
    const top = todo("in_review");
    const kid = todo("executing", top.id);
    close(top.id, true);
    transition(kid.id, "in_review", "operator", { human: true });
    close(kid.id);
    undo(top.id, "in_review");
    expect(statusOf(kid.id)).toBe("done");
  });
});

describe("the parent's owner and an undone close", () => {
  const settles = (childId: string) =>
    db.prepare("SELECT to_status, flushed_at FROM work_item_child_settles WHERE child_id = ? ORDER BY id").all(childId) as Array<{ to_status: string; flushed_at: string | null }>;

  it("is told of neither the close nor the undo when it had not been told yet", () => {
    const kid = todo("in_review", todo("executing").id);
    close(kid.id);
    undo(kid.id, "in_review");
    expect(settles(kid.id)).toEqual([]);
  });

  it("is told the Todo is back in review when it had already been told it was done", () => {
    const kid = todo("in_review", todo("executing").id);
    close(kid.id);
    db.prepare("UPDATE work_item_child_settles SET flushed_at = '2026-01-01T00:00:00.000Z' WHERE child_id = ?").run(kid.id);
    undo(kid.id, "in_review");
    expect(settles(kid.id).map((row) => [row.to_status, row.flushed_at !== null])).toEqual([["done", true], ["in_review", false]]);
  });

  it("is told why a Todo that is blocked again was blocked", () => {
    const parent = todo("executing");
    const kid = todo("executing", parent.id);
    const said = comments.addComment({ workItemId: kid.id, body: "Needs the vendor key.", author: "tree-worker", authorKind: "employee" });
    transition(kid.id, "blocked", "session:abc", { detail: { blockerCommentId: said.id } });
    close(kid.id);
    db.prepare("UPDATE work_item_child_settles SET flushed_at = '2026-01-01T00:00:00.000Z' WHERE child_id = ?").run(kid.id);
    undo(kid.id, "blocked");
    const { message } = settleMessage.childSettlePayload(parent, childSettles.pendingChildSettles(parent.id));
    expect(message).toMatch(/done → blocked by operator\n {2}note: Needs the vendor key\./);
  });
});
