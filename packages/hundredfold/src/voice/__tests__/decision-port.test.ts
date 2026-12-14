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
    expect(port.openFor("voice-s1")).toEqual({
      id, question: "Which first?", options: [{ n: 1, label: "Tenants" }, { n: 2, label: "Everyone" }], recommended: 2, allowOther: false,
    });
  });

  it("is nothing once it is answered or withdrawn, for another session, or when someone else asked it", () => {
    const answered = ask("voice-s2");
    store.markAnswered(db, { id: answered, version: 1, option: 1, text: null, by: "operator", surface: "chat", at: new Date().toISOString(), deliveredTo: null });
    expect(port.openFor("voice-s2")).toBeNull();
    const withdrawn = ask("voice-s3");
    store.markWithdrawn(db, withdrawn, "asker", new Date().toISOString());
    expect(port.openFor("voice-s3")).toBeNull();
    expect(port.openFor("voice-nobody")).toBeNull();
    ask("voice-s4", "another-session");
    expect(port.openFor("voice-s4")).toBeNull();
  });
});
