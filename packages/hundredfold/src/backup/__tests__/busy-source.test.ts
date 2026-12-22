import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupSqliteDatabase } from "../sqlite-backup.js";

let root: string;

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-busy-")); });
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a source that is written to all the time", () => {
  // In rollback-journal mode, SQLite's default, each write from another connection starts the copy over.
  it("finishes the copy of a database that never pauses", async () => {
    const source = path.join(root, "busy.db");
    const db = new Database(source);
    db.exec("CREATE TABLE rows (v TEXT)");
    const insert = db.prepare("INSERT INTO rows (v) VALUES (?)");
    db.transaction(() => { for (let i = 0; i < 2000; i += 1) insert.run("x".repeat(512)); })();
    let writes = 0;
    try {
      await backupSqliteDatabase(source, path.join(root, "copy.db"), () => {
        // Writes on every step; the cap only turns a copy that never finishes into a failure.
        if (writes < 2000) { insert.run("more"); writes += 1; }
      });
    } finally {
      db.close();
    }
    expect(writes).toBeLessThan(100);
  });

  it("counts only waiting for a lock against the time allowed for it", async () => {
    const source = path.join(root, "slow.db");
    const db = new Database(source);
    db.exec("CREATE TABLE rows (v TEXT); INSERT INTO rows VALUES ('kept')");
    db.close();
    const wait = { leftMs: 5 };

    await backupSqliteDatabase(source, path.join(root, "copy.db"), () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30); }, wait);

    expect(wait.leftMs).toBe(5);
  });

  it("waits for a database that is locked when the copy starts, rather than report a copy it never made", async () => {
    const source = path.join(root, "locked.db");
    const db = new Database(source);
    db.exec("CREATE TABLE rows (v TEXT); INSERT INTO rows VALUES ('kept'); BEGIN EXCLUSIVE");
    setTimeout(() => db.exec("COMMIT"), 1500);
    try {
      await backupSqliteDatabase(source, path.join(root, "copy.db"));
    } finally {
      db.close();
    }
    const copy = new Database(path.join(root, "copy.db"), { readonly: true });
    try {
      expect(copy.prepare("SELECT v FROM rows").all()).toEqual([{ v: "kept" }]);
    } finally {
      copy.close();
    }
  });
});
