import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-privacy-schema-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let schema: typeof import("../privacy-schema.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  schema = await import("../privacy-schema.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const TABLES = ["board_privacy", "board_employee_grants", "session_requesters", "session_private_marks", "personal_employees", "removed_member_employees", "personal_employee_sessions", "session_people"];
const AT = "2026-01-01T00:00:00.000Z";

function freshDatabase(name: string) {
  const file = path.join(tmp, name);
  const db = new Database(file);
  migrate.migrateWorkItemsSchema(db, "absent");
  return { file, db };
}

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

const board = (db: import("better-sqlite3").Database, department: string, isPrivate: number, owner: string | null) =>
  db.prepare("INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES (?, ?, ?, '@operator', ?)")
    .run(department, isPrivate, owner, AT);

const requester = (db: import("better-sqlite3").Database, id: string, person: string, source: string, scope: string | null) =>
  db.prepare("INSERT INTO session_requesters (session_id, person, source, scope_board, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, person, source, scope, AT);

describe("the private-board tables are additive", () => {
  it("are created on a fresh database at their frozen shapes, and verify", () => {
    const { db } = freshDatabase("fresh.db");
    expect(schema.PRIVACY_TABLES.map((table) => table.name)).toEqual(TABLES);
    for (const table of schema.PRIVACY_TABLES) expect(shape(storedSql(db, table.name)), table.name).toBe(shape(table.tableDdl));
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
    healed.close();
  });

  it("give a home made before the removed-employees table that table on start, and keep every row it had", () => {
    const { file, db } = freshDatabase("before-marks.db");
    db.prepare("INSERT INTO personal_employees (employee, department, person, fingerprint, created_at) VALUES ('kept-one', 'personal-1', 'user:u1', 'f', ?)").run(AT);
    db.exec("DROP TABLE removed_member_employees");
    db.close();
    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const healed = new Database(file);
    expect(migrate.migrateWorkItemsSchema(healed, "current").rebuilt).toBe(false);
    expect(shape(storedSql(healed, "removed_member_employees"))).toBe(shape(schema.REMOVED_MEMBER_EMPLOYEES_TABLE_DDL));
    expect(healed.prepare("SELECT employee FROM personal_employees").pluck().all()).toEqual(["kept-one"]);
    healed.close();
  });

  it("keep a mark across a restart: the boot that runs again leaves it as it was", () => {
    const { file, db } = freshDatabase("restart-marks.db");
    db.prepare("INSERT INTO removed_member_employees (employee, department, removed_at) VALUES ('gone-one', 'personal-1', ?)").run(AT);
    db.close();
    for (let boot = 0; boot < 2; boot++) {
      expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
      const again = new Database(file);
      migrate.migrateWorkItemsSchema(again, "current");
      expect(again.prepare("SELECT employee, department, removed_at FROM removed_member_employees").all()).toEqual([{ employee: "gone-one", department: "personal-1", removed_at: AT }]);
      again.close();
    }
  });

  it("refuse at preflight when one is present at another shape", () => {
    const { file, db } = freshDatabase("drift.db");
    db.exec("DROP TABLE board_privacy");
    db.exec("CREATE TABLE board_privacy (department TEXT PRIMARY KEY)");
    db.close();
    expect(() => migrate.preflightWorkItemsDatabase(file)).toThrow(migrate.UNSUPPORTED_PRERELEASE_TODO_DATA);
  });
});

describe("the private-board rows", () => {
  it("keep a personal board private, and one per person", () => {
    const { db } = freshDatabase("personal.db");
    expect(() => board(db, "mine", 0, "@operator")).toThrow(/CHECK/);
    board(db, "mine", 1, "@operator");
    expect(() => board(db, "another", 1, "@operator")).toThrow(/UNIQUE/);
    board(db, "shared", 0, null);
    board(db, "secret", 1, null);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("never let a dispatched session be unscoped", () => {
    const { db } = freshDatabase("dispatch.db");
    expect(() => requester(db, "s1", "@operator", "dispatch", null)).toThrow(/CHECK/);
    requester(db, "s1", "@operator", "dispatch", "ops");
    db.close();
  });

  it("open the database with every token a session's people may be, a connector's email included", async () => {
    // A slip in what the boot check lets through would stop the gateway opening its own database, so each token the
    // writers store is written here by the writer and the whole check is run on it.
    const { BEHIND_EMAIL_PREFIX, addPeople, startPeople } = await import("../../calendar/privacy/session-people.js");
    const { db } = freshDatabase("people-tokens.db");
    // A session's source is read as people are added, to tell one from a chat app.
    db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT); INSERT INTO sessions VALUES ('s1', 'web'), ('s2', 'telegram')");
    startPeople(db, "s1", ["@operator", "user:abc", "unknown", "unrecorded", "nobody", `${BEHIND_EMAIL_PREFIX}rae@example.test`, "chat:shared"]);
    addPeople(db, "s2", [`${BEHIND_EMAIL_PREFIX}Rae.Lee+x@example.test`, "chat:telegram:1001"]);
    const stored = db.prepare("SELECT person FROM session_people").pluck().all() as string[];
    expect(stored).toEqual(expect.arrayContaining(["@operator", "user:abc", "unknown", "unrecorded", "nobody", `${BEHIND_EMAIL_PREFIX}rae@example.test`, `${BEHIND_EMAIL_PREFIX}Rae.Lee+x@example.test`]));
    // An older release refuses to open a database with a chat among the people: chats have a table of their own.
    expect(stored.filter((person) => person.startsWith("chat:"))).toEqual([]);
    // The check covers the Todo tables' own database here, as for every other test in this file.
    db.exec("DROP TABLE sessions");
    expect(schema.privacyRowsAreSound(db)).toBe(true);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("refuse a session's person that is neither a slot, one of the named tokens nor an email", () => {
    const people = (db: import("better-sqlite3").Database, person: string) =>
      db.prepare("INSERT INTO session_people (session_id, person, added_at) VALUES ('s1', ?, ?)").run(person, AT);
    for (const [index, person] of ["somebody", "email", "Email:rae@example.test", " email:rae@example.test", "user:", "nobody2", ""].entries()) {
      const { db } = freshDatabase(`people-bad-${index}.db`);
      people(db, person);
      expect(schema.privacyRowsAreSound(db), JSON.stringify(person)).toBe(false);
      expect(() => migrate.verifyCurrentWorkItemSchema(db), JSON.stringify(person)).toThrow();
      db.close();
    }
  });

  it("refuse to verify a person that is no person slot", () => {
    for (const [name, write] of [
      ["owner.db", (db: import("better-sqlite3").Database) => board(db, "mine", 1, "somebody")],
      ["requester.db", (db: import("better-sqlite3").Database) => requester(db, "s1", "user:", "started", null)],
    ] as const) {
      const { db } = freshDatabase(name);
      write(db);
      expect(schema.privacyRowsAreSound(db), name).toBe(false);
      expect(() => migrate.verifyCurrentWorkItemSchema(db), name).toThrow();
      db.close();
    }
  });
});
