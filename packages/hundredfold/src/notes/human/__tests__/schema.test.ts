import { afterAll, beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-notes-schema-"));
process.env.HUNDREDFOLD_HOME = tmp;

let shared: typeof import("../../../shared/db.js");
let migrate: typeof import("../../../work-items/migrate.js");
let schema: typeof import("../schema.js");

beforeAll(async () => {
  shared = await import("../../../shared/db.js");
  migrate = await import("../../../work-items/migrate.js");
  schema = await import("../schema.js");
});

afterAll(() => {
  shared.__closeDbForTest();
});

interface SchemaObject { type: string; name: string; tbl_name: string; sql: string | null }

const objects = (db: import("better-sqlite3").Database) =>
  db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all() as SchemaObject[];

/** The note tables, their indexes and the tables FTS5 keeps behind its own. */
const isNotes = (object: SchemaObject) =>
  schema.NOTES_TABLES.some((table) => object.tbl_name === table.name || object.tbl_name.startsWith(`${table.name}_`));

/** Boot, then close and open the file as the gateway before human notes left it. */
function databaseWithoutNotes(): string {
  const file = shared.initDb().name;
  shared.__closeDbForTest();
  const db = new Database(file);
  for (const table of schema.NOTES_TABLES) db.exec(`DROP TABLE ${table.name}`);
  expect(objects(db).filter(isNotes)).toEqual([]);
  db.close();
  return file;
}

describe("the tables of human notes", () => {
  it("are made when a new database boots", () => {
    const db = shared.initDb();
    const made = new Set(objects(db).filter((object) => object.type === "table").map((object) => object.name));
    for (const table of schema.NOTES_TABLES) expect(made, table.name).toContain(table.name);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
  });

  it("are added to an existing database without touching what it already holds", () => {
    const file = databaseWithoutNotes();
    const before = new Database(file);
    before.exec("INSERT INTO departments (slug, prefix, created_at) VALUES ('ops', 'OPS', 'x')");
    const had = objects(before);
    before.close();

    const db = shared.initDb();
    const added = objects(db).filter((object) => !had.some((old) => old.type === object.type && old.name === object.name));
    // An older gateway still opens the file: everything it made is as it was, and nothing new hangs off it.
    expect(objects(db).filter((object) => !added.some((extra) => extra.name === object.name))).toEqual(had);
    expect(added.length).toBeGreaterThan(0);
    expect(added.filter((object) => !isNotes(object) || object.type === "trigger")).toEqual([]);
    for (const table of schema.NOTES_TABLES) expect(db.pragma(`foreign_key_list(${table.name})`), table.name).toEqual([]);
    expect(db.prepare("SELECT slug FROM departments WHERE slug = 'ops'").pluck().get()).toBe("ops");
  });

  it("have the indexes their lookups use", () => {
    const indexes = objects(shared.initDb()).filter((object) => object.type === "index" && object.sql && isNotes(object));
    expect(indexes.map((index) => index.name).sort()).toEqual([
      "idx_human_note_changes_note", "idx_human_note_people_person", "idx_human_note_reads_at",
      "idx_human_note_versions_note", "idx_human_notes_owner", "idx_text_authors_ref",
    ]);
  });

  it("are held to their shape, like the gateway's other tables", () => {
    const file = shared.initDb().name;
    shared.__closeDbForTest();
    const db = new Database(file);
    db.exec("ALTER TABLE text_authors ADD COLUMN extra TEXT");
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).toThrow();
    db.exec("ALTER TABLE text_authors DROP COLUMN extra");
    db.close();
  });

  it("index a note under its number, and keep the gateway's own repairs among its changes", () => {
    const db = shared.initDb();
    const num = db.prepare(
      "INSERT INTO human_notes (id, title, folder, open_to_company, locked, created_at, updated_at, updated_by) VALUES ('abcdefghijklmnop', 't', '', 0, 0, 'x', 'x', 'x')",
    ).run().lastInsertRowid;
    db.prepare("INSERT INTO human_notes_fts (rowid, title, body) VALUES (?, 'Harbour', 'tides')").run(num);
    expect(db.prepare("SELECT n.id FROM human_notes_fts f JOIN human_notes n ON n.num = f.rowid WHERE human_notes_fts MATCH 'tides'").pluck().all())
      .toEqual(["abcdefghijklmnop"]);
    expect(() => db.prepare(
      "INSERT INTO human_note_changes (id, note_id, \"by\", started_at, kind, blocks, record) VALUES ('c1', 'abcdefghijklmnop', 'nobody', 'x', 'repair', '[]', '{}')",
    ).run()).not.toThrow();
  });

  it("keeps what is in them through a restart", () => {
    shared.initDb().prepare(
      "INSERT INTO text_authors (kind, ref, person, at, fingerprint) VALUES ('todo', 'ABC-1', 'unrecorded', 'x', 'f')",
    ).run();
    shared.__closeDbForTest();
    expect(shared.initDb().prepare("SELECT person FROM text_authors").pluck().all()).toEqual(["unrecorded"]);
  });
});
