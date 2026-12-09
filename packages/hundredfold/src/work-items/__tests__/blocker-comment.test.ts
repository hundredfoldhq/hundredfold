import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-blocker-comment-"));

let store: typeof import("../store.js");
let comments: typeof import("../comments.js");
let blocker: typeof import("../blocker-comment.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  comments = await import("../comments.js");
  blocker = await import("../blocker-comment.js");
  db = (await import("../../shared/db.js")).initDb();
});

const SESSION = "11111111-aaaa-4bbb-8ccc-222222222222";
const mine = { sessionId: SESSION, employee: "builder" };

function say(todoId: string, over: Partial<Parameters<typeof comments.addComment>[0]> = {}) {
  return comments.addComment({ workItemId: todoId, body: "Blocked on the vendor key.", author: "builder", authorKind: "employee", sessionId: SESSION, ...over });
}

function todo() {
  return store.createWorkItem({ title: `blocker ${Math.random()}`, status: "executing", assignee: "builder" });
}

describe("blockerCommentFor", () => {
  it("finds the mover's own comment by session, and by employee when it was written from another session", () => {
    const item = todo();
    const bySession = say(item.id, { author: "someone-else", authorKind: "employee" });
    expect(blocker.blockerCommentFor(item.id, mine)?.id).toBe(bySession.id);

    const other = todo();
    const byEmployee = say(other.id, { sessionId: "33333333-aaaa-4bbb-8ccc-444444444444" });
    expect(blocker.blockerCommentFor(other.id, mine)?.id).toBe(byEmployee.id);
  });

  it("answers the newest of the mover's comments", () => {
    const item = todo();
    say(item.id, { body: "first thought" });
    const latest = say(item.id, { body: "second thought" });
    expect(blocker.blockerCommentFor(item.id, mine)?.id).toBe(latest.id);
  });

  it("does not count a comment by somebody else, or by an operator or system author that shares the employee's name", () => {
    const item = todo();
    say(item.id, { sessionId: undefined, author: "colleague" });
    say(item.id, { sessionId: undefined, author: "builder", authorKind: "operator" });
    expect(blocker.blockerCommentFor(item.id, mine)).toBeUndefined();
  });

  it("does not count a comment the Todo's last status change came after", () => {
    const item = todo();
    say(item.id, { body: "before the move" });
    db.prepare("INSERT INTO work_item_events (id, work_item_id, kind, from_status, to_status, actor, detail, created_at) VALUES (?, ?, 'status_change', 'executing', 'in_review', 'x', NULL, ?)")
      .run(`wie_${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`, item.id, new Date(Date.now() + 60_000).toISOString());
    expect(blocker.blockerCommentFor(item.id, mine)).toBeUndefined();
  });

  it("counts an escalation as a status change too: a comment from before it is not the reason for a later stop", () => {
    const item = todo();
    say(item.id, { body: "before the escalation" });
    db.prepare("INSERT INTO work_item_events (id, work_item_id, kind, from_status, to_status, actor, detail, created_at) VALUES (?, ?, 'escalated', 'executing', 'blocked', 'x', NULL, ?)")
      .run(`wie_${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`, item.id, new Date(Date.now() + 60_000).toISOString());
    expect(blocker.blockerCommentFor(item.id, mine)).toBeUndefined();
  });

  it("does not count a deleted comment", () => {
    const item = todo();
    const said = say(item.id);
    comments.tombstoneComment(said.id, { author: "builder", authorKind: "employee", operator: false });
    expect(blocker.blockerCommentFor(item.id, mine)).toBeUndefined();
  });

  it("finds the operator's own comment for the operator, and only theirs", () => {
    const item = todo();
    say(item.id);
    expect(blocker.blockerCommentFor(item.id, { operator: true })).toBeUndefined();
    const operators = comments.addComment({ workItemId: item.id, body: "Parked: waiting on legal.", author: "operator", authorKind: "operator" });
    expect(blocker.blockerCommentFor(item.id, { operator: true })?.id).toBe(operators.id);
  });

  it("answers nothing when the mover is unknown", () => {
    const item = todo();
    say(item.id);
    expect(blocker.blockerCommentFor(item.id, {})).toBeUndefined();
  });
});
