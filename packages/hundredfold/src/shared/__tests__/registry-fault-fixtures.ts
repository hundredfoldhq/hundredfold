/** Real better-sqlite3 errors, from databases this file damages in a temp directory. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const PAGE = 4096;

function seeded(): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-registry-fault-")), "damaged.db");
  const db = new Database(file);
  db.pragma(`page_size = ${PAGE}`);
  db.exec("CREATE TABLE sessions (id TEXT); INSERT INTO sessions VALUES ('a')");
  db.close();
  return file;
}

function overwrite(file: string, position: number, length: number): void {
  const fd = fs.openSync(file, "r+");
  fs.writeSync(fd, Buffer.alloc(length, 0xa5), 0, length, position);
  fs.closeSync(fd);
}

/** Opens a database whose header (`SQLITE_NOTADB`) or table page (`SQLITE_CORRUPT`) is garbage. */
export function damagedDatabase(damage: "header" | "page"): Database.Database {
  const file = seeded();
  if (damage === "header") overwrite(file, 0, 100);
  else overwrite(file, PAGE, PAGE);
  return new Database(file);
}

export function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error("expected the call to throw");
}

export function busyError(): unknown {
  const file = seeded();
  const holder = new Database(file);
  const waiter = new Database(file, { timeout: 0 });
  holder.exec("BEGIN EXCLUSIVE");
  try {
    return caught(() => waiter.prepare("SELECT * FROM sessions").all());
  } finally {
    holder.exec("ROLLBACK");
    holder.close();
    waiter.close();
  }
}
