import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-voice-decision-port-"));

let db: import("better-sqlite3").Database;
let store: typeof import("../../decisions/store.js");
let port: import("../hub-types.js").VoiceDecisionPort;
beforeAll(async () => {
  db = (await import("../../shared/db.js")).initDb();
  store = await import("../../decisions/store.js");
  port = (await import("../decision-port.js")).decisionPort();
}, 60_000);

const OPERATOR = { kind: "person", slots: ["@operator"] } as const;

/** A Todo and the comment that carries the decision, as an ask on it writes them. */
async function todoComment(): Promise<{ workItemId: string; commentId: string }> {
  const items = await import("../../work-items/store.js");
  const comments = await import("../../work-items/comment-add.js");
  const item = items.createWorkItem({ title: "voice decision fixture", status: "executing" });
  const { comment } = comments.addCommentSilently({ workItemId: item.id, body: "Decision: Which tenants?", author: "scout", authorKind: "employee" });
  return { workItemId: item.id, commentId: comment.id };
}

function askOnTodo(sessionId: string, target: { workItemId: string; commentId: string }, at: string): string {
  const { workItemId, commentId } = target;
  const id = store.newDecisionId();
  store.insertDecision(db, {
    id, askerSessionId: sessionId, askerEmployee: null, targetKind: "todo", targetKey: store.targetKeyOf({ kind: "todo", workItemId }), workItemId, commentId,
    question: "Which tenants?", options: [{ n: 1, label: "Tenants" }, { n: 2, label: "Everyone" }], recommended: null, allowOther: true, context: null, createdAt: at,
  });
  return id;
}

function ask(sessionId: string, asker = sessionId): string {
  const id = store.newDecisionId();
  store.insertDecision(db, {
    id, askerSessionId: asker, askerEmployee: null, targetKind: "chat", targetKey: store.targetKeyOf({ kind: "chat", sessionId }), workItemId: null, commentId: null,
    question: "Which first?", options: [{ n: 1, label: "Tenants" }, { n: 2, label: "Everyone" }], recommended: 2, allowOther: false, context: null, createdAt: new Date().toISOString(),
  });
  return id;
}

describe("the decision a call finds already open on its session", () => {
  it("is the one open decision in that session's chat, as the call reads it", () => {
    const id = ask("voice-s1");
    expect(port.openFor("voice-s1", OPERATOR)).toEqual({
      id, question: "Which first?", options: [{ n: 1, label: "Tenants" }, { n: 2, label: "Everyone" }], recommended: 2, allowOther: false,
    });
  });

  it("is nothing once it is answered or withdrawn, for another session, or when someone else asked it", () => {
    const answered = ask("voice-s2");
    store.markAnswered(db, { id: answered, version: 1, option: 1, text: null, by: "operator", surface: "chat", at: new Date().toISOString(), deliveredTo: null });
    expect(port.openFor("voice-s2", OPERATOR)).toBeNull();
    const withdrawn = ask("voice-s3");
    store.markWithdrawn(db, withdrawn, "asker", new Date().toISOString());
    expect(port.openFor("voice-s3", OPERATOR)).toBeNull();
    expect(port.openFor("voice-nobody", OPERATOR)).toBeNull();
    ask("voice-s4", "another-session");
    expect(port.openFor("voice-s4", OPERATOR)).toBeNull();
  });

  it("is a decision its session has open on a Todo, and the newest when it has several", async () => {
    const older = askOnTodo("voice-s5", await todoComment(), "2026-12-14T10:00:00.000Z");
    expect(port.openFor("voice-s5", OPERATOR)).toMatchObject({ id: older, question: "Which tenants?", allowOther: true });
    const newer = ask("voice-s5");
    expect(port.openFor("voice-s5", OPERATOR)?.id).toBe(newer);
    store.markWithdrawn(db, newer, "asker", new Date().toISOString());
    expect(port.openFor("voice-s5", OPERATOR)?.id).toBe(older);
  });

  it("is not another session's Todo decision", async () => {
    askOnTodo("voice-s6-asker", await todoComment(), new Date().toISOString());
    expect(port.openFor("voice-s6-other", OPERATOR)).toBeNull();
  });
});

describe("the decision of a chat that read a note", () => {
  it("is heard on a call by nobody who may not read the note", async () => {
    const { makeNote, markNote } = await import("../../calendar/__tests__/note-marks-fixture.js");
    const registry = await import("../../sessions/registry.js");
    const noted = (owner: string): string => {
      const id = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${owner}` }).id;
      ask(id);
      markNote(db, id, makeNote(db, { owner }));
      return id;
    };
    expect(port.openFor(noted("@operator"), OPERATOR)).not.toBeNull();
    expect(port.openFor(noted("user:usr_somebody_else"), OPERATOR)).toBeNull();
  });
});
