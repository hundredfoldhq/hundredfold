import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-memory-schema-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let schema: typeof import("../schema.js");
let index: typeof import("../search-index.js");
let activity: typeof import("../activity.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  schema = await import("../schema.js");
  index = await import("../search-index.js");
  activity = await import("../activity.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

const INSERT = `INSERT INTO memory_entries (id, store, text, kind, writer_kind, deposited, created_at, updated_at, version,
    strength_base, strength_at, recall_count, index_state, pinned_at, pinned_by, archived_at)
  VALUES (@id, 'company', 'the deploy window is on Friday', 'fact', 'person', 0, 'then', 'then', 1, 1, 'then', 0, 'pending', @pinnedAt, @pinnedBy, @archivedAt)`;

const row = (id: string, extra: Record<string, string> = {}) => ({ id, pinnedAt: null, pinnedBy: null, archivedAt: null, ...extra });

const matches = (db: import("better-sqlite3").Database, word: string) =>
  db.prepare("SELECT count(*) FROM memory_entries_fts WHERE memory_entries_fts MATCH ?").pluck().get(word);

function fresh(name: string): import("better-sqlite3").Database {
  const db = new Database(path.join(tmp, name));
  migrate.migrateWorkItemsSchema(db, "absent");
  index.migrateMemorySearchIndex(db);
  return db;
}

describe("the memory tables", () => {
  it("are the seven of the data model", () => {
    expect(schema.MEMORY_TABLES.map((table) => table.name))
      .toEqual(["memory_stores", "memory_entries", "memory_index_jobs", "memory_activity", "session_memory_scope",
        "memory_suggestions", "memory_checks"]);
  });

  it("are created on a fresh database at their frozen shape, empty, and verify", () => {
    const db = fresh("fresh.db");
    for (const table of schema.MEMORY_TABLES) {
      expect(shape(storedSql(db, table.name))).toBe(shape(table.tableDdl));
      expect(db.prepare(`SELECT count(*) FROM ${table.name}`).pluck().get()).toBe(0);
    }
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  const columns = (db: import("better-sqlite3").Database, table: string) =>
    (db.prepare("SELECT name FROM pragma_table_info(?)").pluck().all(table) as string[]).join(" ");

  it("hold the columns they were released with, since another would need a migration", () => {
    const db = fresh("columns.db");
    expect(Object.fromEntries(schema.MEMORY_TABLES.map((table) => [table.name, columns(db, table.name)]))).toEqual({
      memory_stores: "id namespace created_at indexed_on",
      memory_entries: "id store text kind writer_kind writer session_id todo_id deposited created_at updated_at version "
        + "strength_base strength_at recall_count last_recalled_at pinned_at pinned_by archived_at archived_reason moved_from index_ref index_state",
      memory_index_jobs: "id entry_id op ref namespace attempts next_at last_error created_at",
      memory_activity: "id ref at action entry_id store target actor_kind actor session_id todo_id rule detail",
      session_memory_scope: "session_id todo_id todo_board todo_counts pinned_at told",
      memory_suggestions: "id entry_id kind target source note state decided_by decided_at created_at text_hash",
      memory_checks: "entry_id store personal_due duplicate_due duplicate_waits duplicate_at",
    });
    db.close();
  });

  /* An older version knows nothing of suggestions, and writes the same database after a rollback. */
  it("let no suggestion outlast a change to its entry, whatever writes the entry", () => {
    const db = fresh("rollback.db");
    for (const id of ["edited", "older", "newer", "deleted", "pinned"]) db.prepare(INSERT).run(row(id));
    const suggest = db.prepare(`INSERT INTO memory_suggestions (id, entry_id, kind, target, source, note, state, created_at, text_hash)
      VALUES (?, ?, ?, ?, 'api', 'a note', 'open', 'then', 'hash')`);
    suggest.run("on-edited", "edited", "move", "board:support");
    suggest.run("on-newer", "newer", "duplicate", "older");
    suggest.run("on-deleted", "deleted", "move", "board:support");
    suggest.run("on-pinned", "pinned", "personal", null);
    db.prepare("UPDATE memory_checks SET duplicate_due = 0").run();
    // The statements an edit, a pin and a delete for good are, with nothing beside them.
    db.prepare("UPDATE memory_entries SET text = 'sold', version = version + 1 WHERE id IN ('edited', 'older')").run();
    db.prepare("UPDATE memory_entries SET pinned_at = 'now', pinned_by = 'someone' WHERE id = 'pinned'").run();
    db.prepare("DELETE FROM memory_entries WHERE id = 'deleted'").run();
    expect(db.prepare("SELECT id, state FROM memory_suggestions ORDER BY id").raw().all())
      .toEqual([["on-edited", "stale"], ["on-newer", "stale"], ["on-pinned", "open"]]);
    expect(db.prepare("SELECT duplicate_due FROM memory_checks WHERE entry_id = 'newer'").pluck().get()).toBe(1);
    db.close();
  });

  it("give one line of Activity per ref", () => {
    const db = fresh("refs.db");
    const insert = db.prepare("INSERT INTO memory_activity (ref, at, action) VALUES (?, 'then', 'write')");
    insert.run("mac_1");
    expect(() => insert.run("mac_1")).toThrow(/UNIQUE/);
    expect(() => insert.run(null)).toThrow(/NOT NULL/);
    db.close();
  });

  it("give a line of Activity a ref that says nothing of how many lines there are", () => {
    const db = fresh("random-refs.db");
    for (let line = 0; line < 8; line += 1) activity.recordActivity(db, { action: "write", by: { kind: "person" } }, new Date());
    const rows = db.prepare("SELECT id, ref FROM memory_activity ORDER BY id").all() as Array<{ id: number; ref: string }>;
    const numbers = rows.map((line) => /^mac_([0-9a-f]{12})$/.exec(line.ref)![1]!);
    rows.forEach((line, index) => {
      expect([Number(numbers[index]), parseInt(numbers[index]!, 16)]).not.toContain(line.id);
      if (index > 0) expect(parseInt(numbers[index]!, 16)).not.toBe(parseInt(numbers[index - 1]!, 16) + 1);
    });
    db.close();
  });

  it("find an entry's open suggestions by the entry, not by reading every open one", async () => {
    const db = fresh("suggestions.db");
    const { raiseSuggestion } = await import("../suggestions.js");
    const asked: string[] = [];
    const spy = { prepare: (sql: string) => { asked.push(sql); return db.prepare(sql); } } as unknown as typeof db;
    raiseSuggestion(spy, { entry: { id: "mem_1", text: "a fact" }, kind: "move", target: "company", source: "api" }, new Date());
    // The one already filed, then what the trigger on a changed entry does.
    const run = [...asked.filter((sql) => !sql.trimStart().startsWith("INSERT")), schema.recheckDuplicatesSql("?"), schema.staleSuggestionsSql("?")];
    const plans = run.map((sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split("?").length - 1).fill("mem_1"))
      .map((step) => (step as { detail: string }).detail).join("; "));
    expect(plans).toHaveLength(3);
    expect(plans[0]).toMatch(/idx_memory_suggestions_(entry|open)/);
    expect(plans[1]).toMatch(/idx_memory_suggestions_target/);
    expect(plans[2]).toMatch(/MULTI-INDEX OR/);
    expect(plans.join()).not.toMatch(/idx_memory_suggestions_newest/);
    db.close();
  });

  it("list the newest live entries of several stores without sorting them all", () => {
    const db = fresh("newest.db");
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM memory_entries WHERE archived_at IS NULL AND store IN ('company', 'board:support')
      ORDER BY created_at DESC, id DESC LIMIT 50`).all() as Array<{ detail: string }>;
    expect(plan.map((step) => step.detail).join("; ")).toMatch(/idx_memory_entries_newest/);
    expect(plan.map((step) => step.detail).join("; ")).not.toMatch(/TEMP B-TREE/);
    db.close();
  });

  it("queue what was saved before the checks' table was made", () => {
    const file = path.join(tmp, "unchecked.db");
    const before = new Database(file);
    migrate.migrateWorkItemsSchema(before, "absent");
    before.exec("DROP TRIGGER memory_checks_new; DROP TRIGGER memory_checks_changed; DROP TRIGGER memory_checks_gone; DROP TABLE memory_checks");
    before.prepare(INSERT).run(row("mem_1"));
    before.close();

    const upgraded = new Database(file);
    migrate.migrateWorkItemsSchema(upgraded, "current");
    upgraded.prepare(INSERT).run(row("mem_2"));
    expect(upgraded.prepare("SELECT entry_id, personal_due FROM memory_checks ORDER BY entry_id").all())
      .toEqual([{ entry_id: "mem_1", personal_due: 1 }, { entry_id: "mem_2", personal_due: 1 }]);
    upgraded.close();
  });

  it("are added to a home that was released without them", () => {
    const file = path.join(tmp, "released.db");
    const released = new Database(file);
    migrate.migrateWorkItemsSchema(released, "absent");
    for (const table of schema.MEMORY_TABLES) released.exec(`DROP TABLE ${table.name}`);
    released.close();

    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const upgraded = new Database(file);
    expect(migrate.migrateWorkItemsSchema(upgraded, "current").rebuilt).toBe(false);
    index.migrateMemorySearchIndex(upgraded);
    expect(() => migrate.verifyCurrentWorkItemSchema(upgraded)).not.toThrow();
    upgraded.prepare(INSERT).run(row("mem_1"));
    expect(matches(upgraded, "deploy")).toBe(1);
    upgraded.close();
  });

  it("refuse at preflight when one is present at another shape", () => {
    const file = path.join(tmp, "changed.db");
    const db = new Database(file);
    migrate.migrateWorkItemsSchema(db, "absent");
    db.exec("DROP TABLE memory_entries");
    db.exec("CREATE TABLE memory_entries (id TEXT PRIMARY KEY, text TEXT)");
    db.close();
    expect(() => migrate.preflightWorkItemsDatabase(file)).toThrow(/prerelease Todo data/);
  });

  it("keep a pinned entry whole: who and when together, and never archived", () => {
    const db = fresh("pins.db");
    const insert = db.prepare(INSERT);
    expect(() => insert.run(row("mem_a", { pinnedAt: "then" }))).toThrow(/CHECK/);
    expect(() => insert.run(row("mem_b", { pinnedAt: "then", pinnedBy: "person", archivedAt: "then" }))).toThrow(/CHECK/);
    expect(() => insert.run(row("mem_c", { pinnedAt: "then", pinnedBy: "person" }))).not.toThrow();
    db.close();
  });

  it("keep the word index in step with the text, and rebuild it when it is lost", () => {
    const db = fresh("words.db");
    db.prepare(INSERT).run(row("mem_1"));
    db.prepare("UPDATE memory_entries SET text = 'releases go out on Monday' WHERE id = 'mem_1'").run();
    expect([matches(db, "friday"), matches(db, "monday")]).toEqual([0, 1]);
    db.exec("DROP TABLE memory_entries_fts");
    index.migrateMemorySearchIndex(db);
    expect(matches(db, "monday")).toBe(1);
    db.prepare("DELETE FROM memory_entries WHERE id = 'mem_1'").run();
    expect(matches(db, "monday")).toBe(0);
    db.close();
  });

  /** Whether any data block of the index still holds the word, whatever a query would find. */
  const inBlocks = (db: import("better-sqlite3").Database, word: string) =>
    (db.prepare("SELECT block FROM memory_entries_fts_data").pluck().all() as Buffer[]).some((block) => block.includes(word));

  it.each(["a new index", "an index rebuilt after it was lost"])("leave no deleted or replaced word in %s's data", (which) => {
    const db = fresh(`secure-${which.length}.db`);
    if (which !== "a new index") {
      db.exec("DROP TABLE memory_entries_fts");
      index.migrateMemorySearchIndex(db);
    }
    index.migrateMemorySearchIndex(db);
    db.prepare(INSERT).run(row("mem_1"));
    db.prepare(INSERT).run(row("mem_2"));
    db.prepare("UPDATE memory_entries SET text = 'the passphrase is xylographic' WHERE id = 'mem_1'").run();
    db.prepare("UPDATE memory_entries SET text = 'the token is quizzaciously' WHERE id = 'mem_2'").run();
    expect([inBlocks(db, "ylographic"), inBlocks(db, "uizzaciously")]).toEqual([true, true]);

    db.prepare("UPDATE memory_entries SET text = 'nothing to see' WHERE id = 'mem_1'").run();
    db.prepare("DELETE FROM memory_entries WHERE id = 'mem_2'").run();
    expect([inBlocks(db, "ylographic"), inBlocks(db, "uizzaciously")]).toEqual([false, false]);
    db.close();
  });

  it("have pow in the bundled SQLite, which the strength query needs", () => {
    const db = new Database(":memory:");
    expect(db.prepare("SELECT pow(2, -1)").pluck().get()).toBe(0.5);
    db.close();
  });
});
