import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-google-schema-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../../work-items/migrate.js");
let schema: typeof import("../schema.js");

beforeAll(async () => {
  migrate = await import("../../../work-items/migrate.js");
  schema = await import("../schema.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();
const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

const TABLES = ["calendar_connections", "calendar_external_events"];

function freshDatabase(name: string) {
  const file = path.join(tmp, name);
  const db = new Database(file);
  migrate.migrateWorkItemsSchema(db, "absent");
  return { file, db };
}

const connection = (over: Record<string, unknown> = {}) => ({
  owner: "@operator", provider: "google", account: "owner@example.com", read_calendars: "[]", sync_tokens: "{}", todo_rules: "{}",
  status: "ok", last_sync_at: null, told_error_at: null, ...over,
});
const event = (over: Record<string, unknown> = {}) => ({
  owner: "@operator", calendar_id: "c", event_id: "e", title: "t", start: "2026-03-02T09:00:00Z", end: "2026-03-02T10:00:00Z", all_day: 0,
  busy: 1, organizer_self: 1, attendee_count: 0, editable: 1, etag: "x", updated: "2026-03-01T00:00:00Z", ...over,
});
function insert(db: import("better-sqlite3").Database, table: string, row: Record<string, unknown>) {
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...Object.values(row));
}

describe("the Google tables", () => {
  it("are created on a fresh database at their frozen shapes, and verify", () => {
    const { db } = freshDatabase("fresh.db");
    expect(schema.GOOGLE_TABLES.map((table) => table.name)).toEqual(TABLES);
    for (const table of schema.GOOGLE_TABLES) expect(shape(storedSql(db, table.name)), table.name).toBe(shape(table.tableDdl));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("have exactly the data model's columns, and none for a credential", () => {
    const { db } = freshDatabase("columns.db");
    const columns = (table: string) => db.prepare(`SELECT name FROM pragma_table_info('${table}')`).pluck().all();
    expect(columns("calendar_connections")).toEqual([
      "owner", "provider", "account", "dedicated_calendar_id", "read_calendars", "sync_tokens", "hide_titles", "todo_rules", "status",
      "last_sync_at", "last_error", "told_error_at",
    ]);
    expect(columns("calendar_external_events")).toEqual([
      "owner", "calendar_id", "event_id", "title", "start", "end", "all_day", "busy", "organizer_self", "attendee_count", "editable",
      "linked_todo_id", "ignored", "etag", "updated", "buffer_before_min", "buffer_after_min",
    ]);
    db.close();
  });

  it("heal a database that predates them, and refuse one present at another shape", () => {
    const { file, db } = freshDatabase("heal.db");
    for (const table of TABLES) db.exec(`DROP TABLE ${table}`);
    db.close();
    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const healed = new Database(file);
    expect(migrate.migrateWorkItemsSchema(healed, "current").rebuilt).toBe(false);
    for (const table of TABLES) expect(storedSql(healed, table), table).toBeTypeOf("string");
    healed.exec("DROP TABLE calendar_connections");
    healed.exec("CREATE TABLE calendar_connections (owner TEXT PRIMARY KEY)");
    healed.close();
    expect(() => migrate.preflightWorkItemsDatabase(file)).toThrow(migrate.UNSUPPORTED_PRERELEASE_TODO_DATA);
  });

  it("verify rows that agree", () => {
    const { db } = freshDatabase("sound.db");
    insert(db, "calendar_connections", connection({
      read_calendars: '[{"id":"c","name":"Work","ignore":true}]', sync_tokens: '{"c":"t"}', last_sync_at: "2026-03-02T09:00:00.000Z",
    }));
    insert(db, "calendar_external_events", event());
    expect(schema.googleRowsAreSound(db)).toBe(true);
    db.close();
  });

  it.each<[string, string, Record<string, unknown>]>([
    ["calendars that are no list", "calendar_connections", { read_calendars: "{}" }],
    ["a calendar with no id", "calendar_connections", { read_calendars: '[{"name":"Work"}]' }],
    ["a sync token that is no text", "calendar_connections", { sync_tokens: '{"c":1}' }],
    ["rules that are no mapping", "calendar_connections", { todo_rules: "[]" }],
    ["a sync time that is no instant", "calendar_connections", { last_sync_at: "yesterday" }],
    ["an event starting at no time", "calendar_external_events", { start: "noon" }],
  ])("refuse %s at boot", (_name, table, over) => {
    const { db } = freshDatabase(`unsound-${Math.random().toString(36).slice(2)}.db`);
    insert(db, table, table === "calendar_connections" ? connection(over) : event(over));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).toThrow(migrate.UNSUPPORTED_PRERELEASE_TODO_DATA);
    db.close();
  });

  it.each<[string, string, Record<string, unknown>]>([
    ["another provider", "calendar_connections", { provider: "other" }],
    ["a status there is not", "calendar_connections", { status: "fine" }],
    ["calendars that are no JSON", "calendar_connections", { read_calendars: "nope" }],
    ["an editable event with guests", "calendar_external_events", { attendee_count: 1 }],
    ["an editable event someone else organises", "calendar_external_events", { organizer_self: 0 }],
    ["a negative buffer", "calendar_external_events", { buffer_before_min: -5 }],
  ])("are kept by the database from holding %s", (_name, table, over) => {
    const { db } = freshDatabase(`checks-${Math.random().toString(36).slice(2)}.db`);
    expect(() => insert(db, table, table === "calendar_connections" ? connection(over) : event(over))).toThrow(/CHECK/);
    db.close();
  });
});

const syncRow = (over: Record<string, unknown> = {}) => {
  const shape = JSON.stringify({ title: "t", start: "2026-03-02T09:00:00.000Z", end: "2026-03-02T10:00:00.000Z", allDay: false });
  return {
    owner: "@operator", kind: "block", ref: "blk_1", calendar_id: "c", event_id: "e", todo_id: null, wanted: shape, seen: shape,
    dismissed: 0, ...over,
  };
};

describe("calendar_google_events", () => {
  const NAME = "calendar_google_events";

  it("is created on a fresh database at its frozen shape, after the tables of the streams before it", () => {
    const { db } = freshDatabase("sync-fresh.db");
    expect(shape(storedSql(db, NAME))).toBe(shape(schema.CALENDAR_GOOGLE_EVENTS_TABLE_DDL));
    expect(db.prepare(`SELECT name FROM pragma_table_info('${NAME}')`).pluck().all()).toEqual([
      "owner", "kind", "ref", "calendar_id", "event_id", "todo_id", "wanted", "seen", "dismissed",
    ]);
    db.close();
  });

  it("heals a database that predates it", () => {
    const { file, db } = freshDatabase("sync-heal.db");
    db.exec(`DROP TABLE ${NAME}`);
    db.close();
    const healed = new Database(file);
    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    migrate.migrateWorkItemsSchema(healed, "current");
    expect(storedSql(healed, NAME)).toBeTypeOf("string");
    healed.close();
  });

  it("refuses a row whose agreed shape is not one", () => {
    const { db } = freshDatabase("sync-unsound.db");
    insert(db, NAME, syncRow({ seen: '{"title":"t"}' }));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).toThrow(migrate.UNSUPPORTED_PRERELEASE_TODO_DATA);
    db.close();
  });

  it.each<[string, Record<string, unknown>]>([
    ["a kind there is not", { kind: "meeting" }],
    ["a shape that is no JSON", { wanted: "nope" }],
  ])("is kept by the database from holding %s", (_name, over) => {
    const { db } = freshDatabase(`sync-checks-${Math.random().toString(36).slice(2)}.db`);
    expect(() => insert(db, NAME, syncRow(over))).toThrow(/CHECK/);
    db.close();
  });
});
