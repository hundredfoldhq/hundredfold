import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-schema-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let schema: typeof import("../schema.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  schema = await import("../schema.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const TABLES = ["calendar_owners", "todo_schedule", "todo_time_precision", "calendar_schedules"];

function freshDatabase(name: string) {
  const file = path.join(tmp, name);
  const db = new Database(file);
  migrate.migrateWorkItemsSchema(db, "absent");
  return { file, db };
}

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

const AT = "2026-01-01T00:00:00.000Z";

describe("the calendar's tables are additive", () => {
  it("are created on a fresh database at their frozen shapes, and verify", () => {
    const { db } = freshDatabase("fresh.db");
    expect(schema.CALENDAR_TABLES.map((table) => table.name)).toEqual(TABLES);
    for (const table of schema.CALENDAR_TABLES) expect(shape(storedSql(db, table.name)), table.name).toBe(shape(table.tableDdl));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("heal a database that predates them, leaving work_items as it was", () => {
    const { file, db } = freshDatabase("heal.db");
    for (const table of TABLES) db.exec(`DROP TABLE ${table}`);
    const before = storedSql(db, "work_items");
    db.close();
    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const healed = new Database(file);
    expect(migrate.migrateWorkItemsSchema(healed, "current").rebuilt).toBe(false);
    for (const table of TABLES) expect(storedSql(healed, table), table).toBeTypeOf("string");
    expect(storedSql(healed, "work_items")).toBe(before);
    expect(() => migrate.verifyCurrentWorkItemSchema(healed)).not.toThrow();
    healed.close();
  });

  it("refuse at preflight when one is present at another shape", () => {
    const { file, db } = freshDatabase("drift.db");
    db.exec("DROP TABLE todo_schedule");
    db.exec("CREATE TABLE todo_schedule (todo_id TEXT PRIMARY KEY)");
    db.close();
    expect(() => migrate.preflightWorkItemsDatabase(file)).toThrow(migrate.UNSUPPORTED_PRERELEASE_TODO_DATA);
  });
});

describe("the calendar's rows", () => {
  const schedule = (db: import("better-sqlite3").Database, id: string, owner: string, weekly = "{}", zone: string | null = null) =>
    db.prepare("INSERT INTO calendar_schedules (id, owner, name, time_zone, weekly, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, owner, id, zone, weekly, AT, AT);
  const owner = (db: import("better-sqlite3").Database, name: string, zone: string | null, defaultSchedule: string | null) =>
    db.prepare("INSERT INTO calendar_owners (owner, enabled, time_zone, default_schedule_id, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?)")
      .run(name, zone, defaultSchedule, AT, AT);

  it("verify when they agree", () => {
    const { db } = freshDatabase("sound.db");
    schedule(db, "s1", "@operator", '{"mon":[["09:00","17:00"]]}', "Europe/London");
    owner(db, "@operator", "Asia/Tokyo", "s1");
    expect(schema.calendarRowsAreSound(db)).toBe(true);
    db.close();
  });

  it.each<[string, (db: import("better-sqlite3").Database) => void]>([
    ["an owner in no zone there is", (db) => owner(db, "@operator", "Mars/Olympus", null)],
    ["an owner whose default is another's schedule", (db) => { schedule(db, "s1", "user:a"); owner(db, "@operator", null, "s1"); }],
    ["an owner whose default is no schedule", (db) => owner(db, "@operator", null, "missing")],
    ["a schedule with overlapping hours", (db) => schedule(db, "s1", "@operator", '{"mon":[["09:00","12:00"],["11:00","13:00"]]}')],
    ["a schedule in no zone there is", (db) => schedule(db, "s1", "@operator", "{}", "Nowhere/City")],
    ["a fixed start that is no instant", (db) => db.prepare("INSERT INTO todo_schedule (todo_id, fixed_start, fixed_duration_min, updated_at) VALUES ('OPS-1', 'soon', 30, ?)").run(AT)],
  ])("refuse %s at boot", (_name, write) => {
    const { db } = freshDatabase(`unsound-${Math.random().toString(36).slice(2)}.db`);
    write(db);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).toThrow(migrate.UNSUPPORTED_PRERELEASE_TODO_DATA);
    db.close();
  });

  it("are held to their own rules by the database", () => {
    const { db } = freshDatabase("checks.db");
    const schedules = (columns: string, values: string) => () => db.exec(`INSERT INTO todo_schedule (todo_id, updated_at, ${columns}) VALUES ('OPS-1', 't', ${values})`);
    expect(schedules("estimate_min", "0")).toThrow(/CHECK/);
    expect(schedules("min_chunk_min", "4")).toThrow(/CHECK/);
    expect(schedules("fixed_start", "'2026-03-05T09:00:00.000Z'")).toThrow(/CHECK/);
    expect(schedules("deadline_kind", "'firm'")).toThrow(/CHECK/);
    expect(() => db.exec("INSERT INTO todo_time_precision (todo_id, field, date_only) VALUES ('OPS-1', 'closed', 1)")).toThrow(/CHECK/);
    db.close();
  });
});
