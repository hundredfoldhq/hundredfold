import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { beforeAll, describe, expect, it } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-orders-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../../work-items/migrate.js");
let schema: typeof import("../schema.js");

beforeAll(async () => {
  migrate = await import("../../../work-items/migrate.js");
  schema = await import("../schema.js");
});

const TABLES = ["calendar_orders", "calendar_links_set_aside", "calendar_turns", "calendar_made_early"];

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

/** Every object of the schema that is not one of the new tables or its index, as SQLite holds it. */
const others = (db: import("better-sqlite3").Database) =>
  db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE tbl_name NOT IN (SELECT value FROM json_each(?)) ORDER BY type, name`)
    .all(JSON.stringify(TABLES));

describe("the tables orders are kept in", () => {
  it("are created on a fresh database at their frozen shape, and verify", () => {
    const db = new Database(path.join(tmp, "fresh.db"));
    migrate.migrateWorkItemsSchema(db, "absent");
    expect(schema.ORDER_TABLES.map(({ name }) => name)).toEqual(TABLES);
    for (const table of schema.ORDER_TABLES) expect(shape(storedSql(db, table.name))).toBe(shape(table.tableDdl));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("are added to a database an older build has used, and nothing that was there changes", () => {
    const file = path.join(tmp, "released.db");
    const released = new Database(file);
    migrate.migrateWorkItemsSchema(released, "absent");
    for (const table of TABLES) released.exec(`DROP TABLE ${table}`);
    const before = others(released);
    released.close();

    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const upgraded = new Database(file);
    expect(migrate.migrateWorkItemsSchema(upgraded, "current").rebuilt).toBe(false);
    expect(() => migrate.verifyCurrentWorkItemSchema(upgraded)).not.toThrow();
    for (const table of TABLES) expect(storedSql(upgraded, table)).toBeDefined();
    // An older build checks only what it knows, so it boots on this database as long as none of that moved.
    expect(others(upgraded)).toEqual(before);
    upgraded.close();
  });

  it("hold one order for a pair, of one of two kinds, between two different ends, set aside whole or not at all", () => {
    const db = new Database(":memory:");
    migrate.migrateWorkItemsSchema(db, "absent");
    const insert = (over: Record<string, unknown>) => db.prepare(
      `INSERT INTO calendar_orders (id, later_id, earlier_id, kind, set_aside_by, set_aside_at, created_by, created_at)
       VALUES (@id, @later, @earlier, @kind, @by, @at, '@operator', 'then')`,
    ).run({ id: "ord_1", later: "TSK-2", earlier: "TSK-1", kind: "after", by: null, at: null, ...over });
    insert({});
    expect(() => insert({ id: "ord_2", kind: "must_after" })).toThrow(/UNIQUE/);
    expect(() => insert({ id: "ord_3", later: "TSK-3", kind: "before" })).toThrow(/CHECK/);
    expect(() => insert({ id: "ord_4", later: "TSK-1" })).toThrow(/CHECK/);
    expect(() => insert({ id: "ord_5", later: "TSK-5", by: "@operator" })).toThrow(/CHECK/);
    db.close();
  });
});

describe("the moment orders began", () => {
  it("is written once, and read back", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    expect(schema.ordersSince(db)).toBe("");
    schema.markOrdersSince(db, new Date("2027-01-04T08:00:00.000Z"));
    schema.markOrdersSince(db, new Date("2027-03-01T08:00:00.000Z"));
    expect(schema.ordersSince(db)).toBe("2027-01-04T08:00:00.000Z");
    db.close();
  });

  it("is written when the gateway first opens its database", async () => {
    const { initDb } = await import("../../../shared/db.js");
    expect(schema.ordersSince(initDb())).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});
