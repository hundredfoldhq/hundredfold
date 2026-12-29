import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-series-parents-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let schema: typeof import("../series-schema.js");
let series: typeof import("../series.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  schema = await import("../series-schema.js");
  series = await import("../series.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

const REPEAT = `INSERT INTO calendar_series (id, owner, board, template, rule, fixed_time, kind, stack_limit, lead_min, starts_on, ends_on, owed_from, paused, ended_at, created_by, created_at, updated_at)
  VALUES ('ser_old', '@operator', 'platform', '{"title":"Weekly review","estimateMin":30}', '{"freq":"weekly","interval":1,"days":["fri"]}', '10:00', 'skippable', 3, 60, '2027-01-04', '2027-06-30', '2027-01-04', 1, NULL, '@operator', 'then', 'then')`;

/** The Todo a repeat is made under is a side table (calendar G10.2): `calendar_series` itself does not change shape. */
describe("the series parents table is additive", () => {
  it("is created on a fresh database at its frozen shape, and verifies", () => {
    const db = new Database(path.join(tmp, "fresh.db"));
    migrate.migrateWorkItemsSchema(db, "absent");
    const [table] = schema.SERIES_PARENT_TABLES;
    expect(shape(storedSql(db, table!.name))).toBe(shape(table!.tableDdl));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    expect(shape(storedSql(db, "calendar_series"))).toBe(shape(schema.CALENDAR_SERIES_TABLE_DDL));
    db.close();
  });

  it("is added to a home that was released without it: its repeats and what they made read exactly as before", () => {
    const file = path.join(tmp, "released.db");
    const released = new Database(file);
    migrate.migrateWorkItemsSchema(released, "absent");
    released.prepare(REPEAT).run();
    released.prepare("INSERT INTO calendar_occurrences (series_id, period_start, todo_id, due_at, kind) VALUES ('ser_old', '2027-01-04', 'TSK-1', '2027-01-11T00:00:00.000Z', 'skippable')").run();
    released.exec("DROP TABLE calendar_series_parents");
    const rows = () => ({
      series: released.prepare("SELECT * FROM calendar_series ORDER BY id").all(),
      occurrences: released.prepare("SELECT * FROM calendar_occurrences ORDER BY series_id, period_start").all(),
    });
    const before = rows();
    released.close();

    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const upgraded = new Database(file);
    expect(migrate.migrateWorkItemsSchema(upgraded, "current").rebuilt).toBe(false);
    expect(() => migrate.verifyCurrentWorkItemSchema(upgraded)).not.toThrow();
    expect({
      series: upgraded.prepare("SELECT * FROM calendar_series ORDER BY id").all(),
      occurrences: upgraded.prepare("SELECT * FROM calendar_occurrences ORDER BY series_id, period_start").all(),
    }).toEqual(before);
    // It reads as a repeat with no parent, paused and with its end date as it was, and a parent can then be given.
    expect(series.readSeries(upgraded, "ser_old")).toMatchObject({
      parentId: null, board: "platform", kind: "skippable", stackLimit: 3, leadMin: 60, paused: true, endsOn: "2027-06-30", fixedTime: "10:00",
      template: { title: "Weekly review", estimateMin: 30 },
    });
    expect(upgraded.prepare("SELECT COUNT(*) FROM calendar_series_parents").pluck().get()).toBe(0);
    upgraded.close();
  });

  it("refuses at preflight when it is present at another shape", () => {
    const file = path.join(tmp, "changed.db");
    const db = new Database(file);
    migrate.migrateWorkItemsSchema(db, "absent");
    db.exec("DROP TABLE calendar_series_parents");
    db.exec("CREATE TABLE calendar_series_parents (series_id TEXT PRIMARY KEY, parent_id TEXT, note TEXT)");
    db.close();
    expect(() => migrate.preflightWorkItemsDatabase(file)).toThrow(/prerelease Todo data/);
  });
});
