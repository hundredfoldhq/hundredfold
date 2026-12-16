import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-kinds-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let schema: typeof import("../placement-schema.js");
let store: typeof import("../placement-store.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  schema = await import("../placement-schema.js");
  store = await import("../placement-store.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

/** The kind of a busy row is a side table (plan call C68): `calendar_busy_blocks` itself does not change shape. */
describe("the busy kinds table is additive", () => {
  it("is created on a fresh database at its frozen shape, and verifies", () => {
    const db = new Database(path.join(tmp, "fresh.db"));
    migrate.migrateWorkItemsSchema(db, "absent");
    const [table] = schema.BUSY_KIND_TABLES;
    expect(shape(storedSql(db, table!.name))).toBe(shape(table!.tableDdl));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    expect(shape(storedSql(db, "calendar_busy_blocks"))).toBe(shape(schema.CALENDAR_BUSY_BLOCKS_TABLE_DDL));
    expect(() => db.prepare("INSERT INTO calendar_busy_kinds (busy_id, kind) VALUES ('x', 'meeting')").run()).toThrow(/CHECK/);
    db.close();
  });

  it("is added to a home that was released without it: its busy time, changed days and changes read as before", () => {
    const file = path.join(tmp, "released.db");
    const released = new Database(file);
    migrate.migrateWorkItemsSchema(released, "absent");
    released.prepare("INSERT INTO calendar_owners (owner, enabled, created_at, updated_at) VALUES ('@operator', 1, 'then', 'then')").run();
    released.prepare(
      `INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, created_by, reason, created_at, updated_at)
       VALUES ('bsy_old', '@operator', 'Dentist', '2027-01-04T12:00:00.000Z', '2027-01-04T13:00:00.000Z', 0, 'x', 'booked by Sam', 'then', 'then')`,
    ).run();
    released.prepare(
      `INSERT INTO calendar_day_overrides (owner, date, kind, ranges, reason, created_by, created_at)
       VALUES ('@operator', '2027-01-05', 'start_later', '[["11:00","24:00"]]', 'late start', 'x', 'then')`,
    ).run();
    released.prepare(
      `INSERT INTO calendar_changes (id, owner, at, actor, source, entity, entity_id, before, after, reason)
       VALUES ('chg_old', '@operator', 'then', 'x', 'tool', 'busy', 'bsy_old', NULL,
         '{"title":"Dentist","start":"2027-01-04T12:00:00.000Z","end":"2027-01-04T13:00:00.000Z","allDay":false,"repeat":null,"bufferBeforeMin":null,"bufferAfterMin":null}', 'booked')`,
    ).run();
    released.exec("DROP TABLE calendar_busy_kinds");
    released.close();

    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const upgraded = new Database(file);
    expect(migrate.migrateWorkItemsSchema(upgraded, "current").rebuilt).toBe(false);
    expect(() => migrate.verifyCurrentWorkItemSchema(upgraded)).not.toThrow();
    // The old row reads as an Unavailable, and its reason is not a note.
    expect(store.readBusy(upgraded, "bsy_old")).toMatchObject({ kind: "unavailable", noted: false, note: null, title: "Dentist" });
    expect(upgraded.prepare("SELECT reason FROM calendar_busy_blocks WHERE id = 'bsy_old'").pluck().get()).toBe("booked by Sam");
    expect(store.readOverride(upgraded, "@operator", "2027-01-05")).toMatchObject({ kind: "start_later", reason: "late start" });
    expect(upgraded.prepare("SELECT COUNT(*) FROM calendar_changes").pluck().get()).toBe(1);
    upgraded.close();
  });

  it("refuses at preflight when it is present at another shape", () => {
    const file = path.join(tmp, "changed.db");
    const db = new Database(file);
    migrate.migrateWorkItemsSchema(db, "absent");
    db.exec("DROP TABLE calendar_busy_kinds");
    db.exec("CREATE TABLE calendar_busy_kinds (busy_id TEXT PRIMARY KEY, kind TEXT, note TEXT)");
    db.close();
    expect(() => migrate.preflightWorkItemsDatabase(file)).toThrow(/prerelease Todo data/);
  });
});
