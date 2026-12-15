import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-attention-nodecisions-"));

let db: import("better-sqlite3").Database;
let store: typeof import("../store.js");
beforeAll(async () => {
  db = (await import("../../shared/db.js")).initDb();
  store = await import("../store.js");
}, 60_000);

const decisionsTable = () => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'decisions'").get();

describe("the operator's Needs-you queue on an install that has never asked a decision", () => {
  it("lists the Todos that wait on the operator, and reading it creates no decisions table", () => {
    const item = store.createWorkItem({ title: "waits on you", assignee: "operator", status: "blocked" });
    expect(decisionsTable()).toBeUndefined();
    const queue = store.listWorkItems({ needsAttentionFor: "operator", needsAttentionOperator: true }).map((row) => row.id);
    expect(queue).toContain(item.id);
    expect(decisionsTable()).toBeUndefined();
  });
});
