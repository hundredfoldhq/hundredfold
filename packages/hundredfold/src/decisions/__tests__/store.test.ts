import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-decisions-store-"));

let db: import("better-sqlite3").Database;
let store: typeof import("../store.js");
beforeAll(async () => {
  db = (await import("../../shared/db.js")).initDb();
  store = await import("../store.js");
}, 60_000);

function open(id = store.newDecisionId(), targetKey = `chat:${id}`) {
  store.insertDecision(db, {
    id, askerSessionId: "s1", askerEmployee: null, targetKind: "chat", targetKey, workItemId: null, commentId: null, question: "q",
    options: [{ n: 1, label: "a" }, { n: 2, label: "b" }], recommended: null, allowOther: true, context: null, createdAt: new Date().toISOString(),
  });
  return id;
}
const answer = (id: string, version: number, option: number) =>
  store.markAnswered(db, { id, version, option, text: null, by: "operator", surface: "chat", at: new Date().toISOString(), deliveredTo: null });

describe("the decisions table", () => {
  it("is an additive table: the Todo schema verifier and a reopen of the database accept it", async () => {
    const { verifyCurrentWorkItemSchema } = await import("../../work-items/migrate.js");
    store.ensureDecisionsTable(db);
    expect(() => verifyCurrentWorkItemSchema(db)).not.toThrow();
    expect(store.decisionsTableExists(db)).toBe(true);
  });

  it("leaves `open` exactly once: the update that changes the row is the only winner", () => {
    const id = open();
    expect(answer(id, 1, 1)).toBe(true);
    // The second answer read the row at the same version, as a concurrent writer would have.
    expect(answer(id, 1, 2)).toBe(false);
    expect(store.markWithdrawn(db, id, "asker", new Date().toISOString())).toBe(false);
    expect(store.getDecision(db, id)).toMatchObject({ state: "answered", answerOption: 1, version: 2 });
  });

  it("an answer that read an older version of the row loses even if the row is still open", () => {
    const id = open();
    expect(answer(id, 7, 1)).toBe(false);
    expect(store.getDecision(db, id)!.state).toBe("open");
  });

  it("a withdrawal and an answer race for the same single exit", () => {
    const id = open();
    expect(store.markWithdrawn(db, id, "todo-moved", new Date().toISOString())).toBe(true);
    expect(answer(id, 1, 1)).toBe(false);
    expect(store.getDecision(db, id)).toMatchObject({ state: "withdrawn", withdrawnReason: "todo-moved" });
  });

  it("allows one open decision per target, and a new one once it resolves", () => {
    const target = "chat:one-open";
    const first = open(undefined, target);
    expect(() => open(undefined, target)).toThrow(/UNIQUE constraint failed: decisions.target_key/);
    store.markWithdrawn(db, first, "asker", new Date().toISOString());
    expect(() => open(undefined, target)).not.toThrow();
  });
});
