import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { beforeAll, describe, expect, it } from "vitest";

/** `calendar_hook_runs` and `calendar_notices` as additive tables. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-hook-tables-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let schema: typeof import("../hooks/schema.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  schema = await import("../hooks/schema.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

function freshDatabase(name: string) {
  const file = path.join(tmp, name);
  const db = new Database(file);
  migrate.migrateWorkItemsSchema(db, "absent");
  return { file, db };
}

const storedSql = (db: Database.Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table) as { sql: string } | undefined)?.sql;
const columns = (db: Database.Database, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name);

describe("calendar_hook_runs", () => {
  it("is created at its frozen shape and verifies", () => {
    const { db } = freshDatabase("hook-runs.db");
    expect(shape(storedSql(db, "calendar_hook_runs"))).toBe(shape(schema.CALENDAR_HOOK_RUNS_TABLE_DDL));
    expect(columns(db, "calendar_hook_runs")).toEqual([
      "id", "hook_id", "event", "owner", "payload_digest", "action", "status", "chain", "started_at", "ended_at", "error",
    ]);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("holds no payload, and only a calendar event", () => {
    const { db } = freshDatabase("hook-runs-shape.db");
    const insert = (event: string) => db.prepare(
      `INSERT INTO calendar_hook_runs (id, hook_id, event, owner, payload_digest, action, status, started_at)
       VALUES ('r', 'h', ?, '@operator', 'd', 'none', 'ok', '2027-01-04T08:00:00.000Z')`,
    ).run(event);
    expect(() => insert("calendar.synced")).not.toThrow();
    db.exec("DELETE FROM calendar_hook_runs");
    expect(() => insert("todo.created")).toThrow(/CHECK/);
    db.close();
  });

  it("heals a database that predates it", () => {
    const { file, db } = freshDatabase("hook-runs-heal.db");
    db.exec("DROP TABLE calendar_hook_runs; DROP TABLE calendar_notices");
    db.close();
    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const healed = new Database(file);
    expect(migrate.migrateWorkItemsSchema(healed, "current").rebuilt).toBe(false);
    expect(storedSql(healed, "calendar_hook_runs")).toBeTypeOf("string");
    expect(storedSql(healed, "calendar_notices")).toBeTypeOf("string");
    healed.close();
  });

  it("refuses boot on a row with no real time", () => {
    const { db } = freshDatabase("hook-runs-unsound.db");
    db.exec(`INSERT INTO calendar_hook_runs (id, hook_id, event, owner, payload_digest, action, status, started_at)
             VALUES ('r', 'h', 'calendar.synced', '@operator', 'd', 'none', 'ok', 'soon')`);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).toThrow();
    db.close();
  });
});

describe("calendar_notices", () => {
  it("is created at its frozen shape, and tells a notice once for each owner, kind and key", () => {
    const { db } = freshDatabase("notices.db");
    expect(shape(storedSql(db, "calendar_notices"))).toBe(shape(schema.CALENDAR_NOTICES_TABLE_DDL));
    expect(columns(db, "calendar_notices")).toEqual(["owner", "kind", "key", "sent_at"]);
    const insert = (owner: string, kind: string) =>
      db.prepare("INSERT INTO calendar_notices (owner, kind, key, sent_at) VALUES (?, ?, 'LON-1|2027-01-04T10:00:00.000Z', '2027-01-04T09:55:00.000Z')").run(owner, kind);
    insert("@operator", "block_start");
    expect(() => insert("@operator", "block_start")).toThrow(/UNIQUE|PRIMARY/);
    expect(() => insert("user:ada", "block_start")).not.toThrow();
    expect(() => insert("@operator", "weekly")).toThrow(/CHECK/);
    db.close();
  });

  it("refuses boot on a row with no real time", () => {
    const { db } = freshDatabase("notices-unsound.db");
    db.exec("INSERT INTO calendar_notices (owner, kind, key, sent_at) VALUES ('@operator', 'daily_plan', '2027-01-04', 'later')");
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).toThrow();
    db.close();
  });
});
