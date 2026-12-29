import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-preferred-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let preferred: typeof import("../preferred-time.js");
let todoSchedule: typeof import("../todo-schedule.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  preferred = await import("../preferred-time.js");
  todoSchedule = await import("../todo-schedule.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

/** A Todo's preferred time is a side table: `todo_schedule`, which the exact-shape check holds, does not change shape. */
describe("the preferred time table is additive", () => {
  it("is created on a fresh database at its frozen shape, and verifies", () => {
    const db = new Database(path.join(tmp, "fresh.db"));
    migrate.migrateWorkItemsSchema(db, "absent");
    const [table] = preferred.PREFERRED_TIME_TABLES;
    expect(shape(storedSql(db, table!.name))).toBe(shape(table!.tableDdl));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    expect(() => db.prepare("INSERT INTO todo_preferred_time (todo_id, time, flex_min) VALUES ('x', '12:30', 45)").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO todo_preferred_time (todo_id, time, flex_min) VALUES ('x', NULL, 60)").run()).toThrow(/NOT NULL/);
    db.close();
  });

  it("is added to a home that was released without it: its Todos' scheduling reads as before, with no preferred time", () => {
    const file = path.join(tmp, "released.db");
    const released = new Database(file);
    migrate.migrateWorkItemsSchema(released, "absent");
    released.prepare(
      `INSERT INTO todo_schedule (todo_id, estimate_min, estimate_kind, auto_schedule, fixed_start, fixed_duration_min, updated_at)
       VALUES ('todo-old', 45, 'confirmed', 1, '2027-01-05T09:00:00.000Z', 30, 'then')`,
    ).run();
    released.exec("DROP TABLE todo_preferred_time");
    released.close();

    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const upgraded = new Database(file);
    expect(migrate.migrateWorkItemsSchema(upgraded, "current").rebuilt).toBe(false);
    expect(() => migrate.verifyCurrentWorkItemSchema(upgraded)).not.toThrow();
    expect(todoSchedule.readScheduleFields(upgraded, "todo-old")).toMatchObject({
      estimateMin: 45, autoSchedule: true, fixedStart: "2027-01-05T09:00:00.000Z", fixedDurationMin: 30, preferredTime: null, preferredFlexMin: null,
    });
    upgraded.close();
  });

  it("refuses at preflight when it is present at another shape", () => {
    const file = path.join(tmp, "changed.db");
    const db = new Database(file);
    migrate.migrateWorkItemsSchema(db, "absent");
    db.exec("DROP TABLE todo_preferred_time");
    db.exec("CREATE TABLE todo_preferred_time (todo_id TEXT PRIMARY KEY, time TEXT, flex_min INTEGER, note TEXT)");
    db.close();
    expect(() => migrate.preflightWorkItemsDatabase(file)).toThrow(/prerelease Todo data/);
  });

  it("refuses to boot on a time that is not a time of day", () => {
    const file = path.join(tmp, "unsound.db");
    const db = new Database(file);
    migrate.migrateWorkItemsSchema(db, "absent");
    db.prepare("INSERT INTO todo_preferred_time (todo_id, time, flex_min) VALUES ('x', '25:99', 60)").run();
    expect(preferred.preferredTimeRowsAreSound(db)).toBe(false);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).toThrow();
    db.close();
  });
});

describe("a Todo's preferred time is kept with its scheduling fields", () => {
  const fresh = () => {
    const db = new Database(path.join(tmp, `fields-${Math.random()}.db`));
    migrate.migrateWorkItemsSchema(db, "absent");
    return db;
  };

  it("is written, read and cleared with them, and survives a write of any other field", () => {
    const db = fresh();
    const none = todoSchedule.readScheduleFields(db, "t1");
    expect(none).toMatchObject({ preferredTime: null, preferredFlexMin: null });
    todoSchedule.writeScheduleFields(db, "t1", { ...none, estimateMin: 30, preferredTime: "12:30", preferredFlexMin: 120 }, "now");
    expect(todoSchedule.readScheduleFields(db, "t1")).toMatchObject({ estimateMin: 30, preferredTime: "12:30", preferredFlexMin: 120 });
    todoSchedule.writeScheduleFields(db, "t1", { ...todoSchedule.readScheduleFields(db, "t1"), progressMin: 10 }, "later");
    expect(todoSchedule.readScheduleFields(db, "t1")).toMatchObject({ progressMin: 10, preferredTime: "12:30", preferredFlexMin: 120 });
    todoSchedule.writeScheduleFields(db, "t1", { ...todoSchedule.readScheduleFields(db, "t1"), preferredTime: null, preferredFlexMin: null }, "last");
    expect(db.prepare("SELECT COUNT(*) FROM todo_preferred_time").pluck().get()).toBe(0);
    db.close();
  });

  it("is never written with a fixed time, or without how far it may move", () => {
    const db = fresh();
    const base = todoSchedule.readScheduleFields(db, "t2");
    expect(() => todoSchedule.writeScheduleFields(db, "t2", {
      ...base, fixedStart: "2027-01-05T09:00:00.000Z", fixedDurationMin: 30, preferredTime: "12:30", preferredFlexMin: 60,
    }, "now")).toThrow(/not both/);
    expect(() => todoSchedule.writeScheduleFields(db, "t2", { ...base, preferredTime: "12:30", preferredFlexMin: null }, "now")).toThrow(/go together/);
    db.close();
  });

  it("takes only a time of day on the 5-minute step", () => {
    expect(["00:00", "12:30", "23:55"].every(preferred.isPreferredClock)).toBe(true);
    expect(["12:32", "24:00", "9:00", "12:30:00", "", 1230, null].some(preferred.isPreferredClock)).toBe(false);
  });

  it("says how far it may move in words", () => {
    expect([30, 60, 120, 1440].map(preferred.flexWords)).toEqual([
      "give or take 30 minutes", "give or take 1 hour", "give or take 2 hours", "any time that day",
    ]);
  });
});
