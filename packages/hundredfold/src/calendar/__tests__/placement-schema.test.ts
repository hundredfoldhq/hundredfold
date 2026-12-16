import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-placement-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let schema: typeof import("../placement-schema.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  schema = await import("../placement-schema.js");
});

const TABLES = [
  "calendar_day_overrides", "calendar_busy_blocks", "calendar_work_blocks", "calendar_deadline_states", "calendar_changes",
];

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

function freshDatabase(name: string) {
  const file = path.join(tmp, name);
  const db = new Database(file);
  migrate.migrateWorkItemsSchema(db, "absent");
  return { file, db };
}

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

describe("the placer's tables are additive", () => {
  it("are created on a fresh database at their frozen shapes, and verify", () => {
    const { db } = freshDatabase("fresh.db");
    expect(schema.PLACEMENT_TABLES.map((table) => table.name)).toEqual(TABLES);
    for (const table of schema.PLACEMENT_TABLES) expect(shape(storedSql(db, table.name)), table.name).toBe(shape(table.tableDdl));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("freeze their columns", () => {
    const { db } = freshDatabase("columns.db");
    const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name);
    expect(columns("calendar_day_overrides")).toEqual(["owner", "date", "kind", "ranges", "reason", "created_by", "created_at"]);
    expect(columns("calendar_busy_blocks")).toEqual(["id", "owner", "title", "start", "end", "all_day", "repeat",
      "buffer_before_min", "buffer_after_min", "created_by", "reason", "created_at", "updated_at"]);
    expect(columns("calendar_work_blocks")).toEqual(["id", "todo_id", "owner", "start", "end", "source", "pinned", "done_min",
      "run_id", "reason", "google_event_id", "version", "created_at", "updated_at"]);
    expect(columns("calendar_deadline_states")).toEqual(
      ["todo_id", "owner", "state", "shortfall_min", "why", "since", "told_state", "told_at"]);
    expect(columns("calendar_changes")).toEqual(
      ["id", "owner", "at", "actor", "source", "entity", "entity_id", "before", "after", "reason", "undone_by"]);
    db.close();
  });

  it("heal a database that predates them", () => {
    const { file, db } = freshDatabase("heal.db");
    for (const table of TABLES) db.exec(`DROP TABLE ${table}`);
    db.close();
    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const healed = new Database(file);
    expect(migrate.migrateWorkItemsSchema(healed, "current").rebuilt).toBe(false);
    for (const table of TABLES) expect(storedSql(healed, table), table).toBeTypeOf("string");
    healed.close();
  });

  it.each([
    ["an override whose ranges are not hours", "INSERT INTO calendar_day_overrides VALUES ('@operator', '2027-01-04', 'block', '[[\"9\",\"10\"]]', NULL, 'x', 'x')"],
    ["a busy block with no real start", "INSERT INTO calendar_busy_blocks VALUES ('b', '@operator', 't', 'soon', 'z', 0, NULL, NULL, NULL, 'x', NULL, 'x', 'x')"],
    ["a repeat rule that is not one", "INSERT INTO calendar_busy_blocks VALUES ('b', '@operator', 't', '2027-01-04T09:00:00.000Z', '2027-01-04T10:00:00.000Z', 0, '{\"freq\":\"yearly\"}', NULL, NULL, 'x', NULL, 'x', 'x')"],
    ["a work block with no real time", "INSERT INTO calendar_work_blocks VALUES ('w', 'T-1', '@operator', 'a', 'b', 'person', 1, 0, NULL, 'r', NULL, 1, 'x', 'x')"],
  ])("refuse boot on %s", (_name, insert) => {
    const { db } = freshDatabase(`unsound-${Math.random()}.db`);
    db.exec(insert);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).toThrow();
    db.close();
  });
});
