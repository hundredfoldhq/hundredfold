import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

/** Plan call C56.2: private words are a new side table, so a home from a release boots and one with rows in it restarts. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-private-words-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let schema: typeof import("../placement-schema.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  schema = await import("../placement-schema.js");
});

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

const put = (db: import("better-sqlite3").Database, side: string, changeId: string | null, boards = '["home"]') =>
  db.prepare(
    `INSERT INTO calendar_private_words (id, owner, entity, entity_id, field, side, change_id, words, boards, created_at)
     VALUES (?, '@operator', 'busy', 'busy_1', 'title', ?, ?, 'zebrafish', ?, 'x')`,
  ).run(`pw_${Math.random()}`, side, changeId, boards);

describe("the table of private words", () => {
  it("is created on a fresh database at its frozen shape, and verifies", () => {
    const { db } = freshDatabase("fresh.db");
    expect(schema.PRIVATE_WORDS_TABLES.map((table) => table.name)).toEqual(["calendar_private_words"]);
    expect(shape(storedSql(db, "calendar_private_words"))).toBe(shape(schema.CALENDAR_PRIVATE_WORDS_TABLE_DDL));
    expect((db.prepare("PRAGMA table_info(calendar_private_words)").all() as Array<{ name: string }>).map((column) => column.name))
      .toEqual(["id", "owner", "entity", "entity_id", "field", "side", "change_id", "words", "boards", "created_at"]);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("changes no table a release shipped", () => {
    const { db } = freshDatabase("shapes.db");
    for (const table of schema.PLACEMENT_TABLES) expect(shape(storedSql(db, table.name)), table.name).toBe(shape(table.tableDdl));
    db.close();
  });

  it("is added to a home from a release that has none, keeping its calendar rows", () => {
    const { file, db } = freshDatabase("released.db");
    db.exec(`INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, created_by, created_at, updated_at)
      VALUES ('busy_1', '@operator', 'Dentist', '2027-01-04T09:00:00.000Z', '2027-01-04T10:00:00.000Z', 0, '@operator', 'x', 'x')`);
    db.exec("DROP TABLE calendar_private_words");
    db.close();
    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const upgraded = new Database(file);
    expect(migrate.migrateWorkItemsSchema(upgraded, "current").rebuilt).toBe(false);
    expect(storedSql(upgraded, "calendar_private_words")).toBeTypeOf("string");
    expect(upgraded.prepare("SELECT title FROM calendar_busy_blocks").pluck().all()).toEqual(["Dentist"]);
    expect(() => migrate.verifyCurrentWorkItemSchema(upgraded)).not.toThrow();
    upgraded.close();
  });

  it("keeps its rows through a restart", () => {
    const { file, db } = freshDatabase("restart.db");
    put(db, "live", null);
    put(db, "before", "chg_1");
    put(db, "reason", "chg_1");
    db.close();
    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const restarted = new Database(file);
    migrate.migrateWorkItemsSchema(restarted, "current");
    expect(() => migrate.verifyCurrentWorkItemSchema(restarted)).not.toThrow();
    expect(restarted.prepare("SELECT side FROM calendar_private_words ORDER BY side").pluck().all()).toEqual(["before", "live", "reason"]);
    restarted.close();
  });

  it.each([
    ["a live row that names a change", (db: Database.Database) => put(db, "live", "chg_1")],
    ["a held row that names none", (db: Database.Database) => put(db, "before", null)],
    ["boards that are not a list", (db: Database.Database) => put(db, "live", null, '"home"')],
    ["boards that are not JSON", (db: Database.Database) => put(db, "live", null, "home")],
    ["a side it has none of", (db: Database.Database) => put(db, "since", "chg_1")],
    ["a second live row for one field", (db: Database.Database) => { put(db, "live", null); put(db, "live", null); }],
  ])("refuses %s", (_name, insert) => {
    const { db } = freshDatabase(`bad-${Math.random()}.db`);
    expect(() => insert(db)).toThrow();
    db.close();
  });
});

describe("the indexes of private words", () => {
  const plan = (db: import("better-sqlite3").Database, sql: string, ...args: unknown[]) =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map((row) => row.detail).join(" | ");

  it("serve each lookup of what a change holds, and of a calendar's live words, without scanning the table", async () => {
    const { SQL } = await import("../privacy/words.js");
    const { db } = freshDatabase("plans.db");
    for (let i = 0; i < 50; i++) {
      db.prepare(
        `INSERT INTO calendar_private_words (id, owner, entity, entity_id, field, side, change_id, words, boards, created_at)
         VALUES (?, '@operator', 'busy', ?, 'title', 'before', ?, 'w', '["home"]', 'x')`,
      ).run(`pw_${i}`, `busy_${i}`, `chg_${i}`);
    }
    db.exec("ANALYZE");
    const held = [[SQL.held, "chg_1", "before"], [SQL.reason, "chg_1"], [SQL.drop, "chg_1"], [SQL.ofChanges, '["chg_1"]']] as const;
    for (const [sql, ...args] of held) expect(plan(db, sql, ...args), sql).toContain("idx_calendar_private_words_held");
    expect(plan(db, SQL.liveOf, "@operator", "busy")).toContain("idx_calendar_private_words_owner");
  });
});
