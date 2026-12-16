import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-operator-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let account: typeof import("../operator-account.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  account = await import("../operator-account.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

describe("the operator's account table is additive", () => {
  it("is created on a fresh database at its frozen shape, and verifies", () => {
    const db = new Database(path.join(tmp, "fresh.db"));
    migrate.migrateWorkItemsSchema(db, "absent");
    const [table] = account.CALENDAR_OPERATOR_TABLES;
    expect(shape(storedSql(db, table!.name))).toBe(shape(table!.tableDdl));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("is added to a home that was released without it, which still boots with its calendar rows", () => {
    const file = path.join(tmp, "released.db");
    const released = new Database(file);
    migrate.migrateWorkItemsSchema(released, "absent");
    released.prepare("INSERT INTO calendar_owners (owner, enabled, created_at, updated_at) VALUES ('user:usr_old', 1, 'then', 'then')").run();
    released.prepare(
      `INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, created_by, created_at, updated_at)
       VALUES ('bsy_old', 'user:usr_old', 'Dentist', '2027-01-04T12:00:00.000Z', '2027-01-04T13:00:00.000Z', 0, 'x', 'then', 'then')`,
    ).run();
    released.exec("DROP TABLE calendar_operator_account");
    released.close();

    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const upgraded = new Database(file);
    expect(migrate.migrateWorkItemsSchema(upgraded, "current").rebuilt).toBe(false);
    expect(() => migrate.verifyCurrentWorkItemSchema(upgraded)).not.toThrow();
    expect(upgraded.prepare("SELECT title FROM calendar_busy_blocks WHERE id = 'bsy_old'").pluck().get()).toBe("Dentist");
    expect(account.readOperatorChoice(upgraded)).toEqual({ state: "never" });
    upgraded.close();
  });

  it("refuses at preflight when it is present at another shape", () => {
    const file = path.join(tmp, "changed.db");
    const db = new Database(file);
    migrate.migrateWorkItemsSchema(db, "absent");
    db.exec("DROP TABLE calendar_operator_account");
    db.exec("CREATE TABLE calendar_operator_account (id INTEGER PRIMARY KEY, user_id TEXT)");
    db.close();
    expect(() => migrate.preflightWorkItemsDatabase(file)).toThrow(/prerelease Todo data/);
  });
});
