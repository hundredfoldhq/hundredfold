import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createHarness, SESSION } from "./hub-harness.js";
import { settle } from "./fakes.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-voice-todo-decision-"));

let db: import("better-sqlite3").Database;
let store: typeof import("../../decisions/store.js");
let decisionPort: typeof import("../decision-port.js").decisionPort;
beforeAll(async () => {
  db = (await import("../../shared/db.js")).initDb();
  store = await import("../../decisions/store.js");
  ({ decisionPort } = await import("../decision-port.js"));
}, 60_000);


/** A Todo and the comment that carries the decision, as an ask on it writes them. */
async function todoComment(): Promise<{ workItemId: string; commentId: string }> {
  const items = await import("../../work-items/store.js");
  const comments = await import("../../work-items/comment-add.js");
  const item = items.createWorkItem({ title: "voice decision fixture", status: "executing" });
  const { comment } = comments.addCommentSilently({ workItemId: item.id, body: "Decision: Which tenants?", author: "scout", authorKind: "employee" });
  return { workItemId: item.id, commentId: comment.id };
}

describe("a Todo decision already open when the call starts", () => {
  it("is read out after ready and the call listens for the answer, through the real decisions port", async () => {
    const { workItemId, commentId } = await todoComment();
    const id = store.newDecisionId();
    store.insertDecision(db, {
      id, askerSessionId: SESSION, askerEmployee: null, targetKind: "todo", targetKey: store.targetKeyOf({ kind: "todo", workItemId }), workItemId, commentId,
      question: "Which tenants go first?", options: [{ n: 1, label: "Affected tenants first" }, { n: 2, label: "Everyone at once" }], recommended: null, allowOther: false, context: null, createdAt: new Date().toISOString(),
    });
    const h = createHarness();
    h.deps.decisions = decisionPort();
    const { socket } = h.connect();
    await settle();
    expect(socket.ofType("ready")).toHaveLength(1);
    expect(h.tts.calls).toEqual(["Which tenants go first?", "One: Affected tenants first.", "Two: Everyone at once."]);
    expect(socket.ofType("decision")).toEqual([{ type: "decision", decisionId: id, phase: "listening", question: "Which tenants go first?" }]);
  });
});
