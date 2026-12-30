import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-sent-by-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../../work-items/migrate.js");
let schema: typeof import("../sent-by-schema.js");
let sentBy: typeof import("../sent-by.js");

beforeAll(async () => {
  migrate = await import("../../../work-items/migrate.js");
  schema = await import("../sent-by-schema.js");
  sentBy = await import("../sent-by.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const storedSql = (db: import("better-sqlite3").Database) =>
  db.prepare("SELECT sql FROM sqlite_master WHERE name = 'connector_sent_messages'").pluck().get() as string | undefined;

const columns = (db: import("better-sqlite3").Database) =>
  (db.prepare("SELECT name FROM pragma_table_info('connector_sent_messages')").pluck().all() as string[]).join(" ");

describe("the table of who sent each message", () => {
  it("is created at its frozen shape on a fresh database, and verifies", () => {
    const db = new Database(path.join(tmp, "fresh.db"));
    migrate.migrateWorkItemsSchema(db, "absent");
    expect(shape(storedSql(db))).toBe(shape(schema.CONNECTOR_SENT_MESSAGES_TABLE_DDL));
    expect(columns(db)).toBe("connector bot channel message_id employee labelled boards sent_at");
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("is added to a home that was released without it", () => {
    const file = path.join(tmp, "released.db");
    const released = new Database(file);
    migrate.migrateWorkItemsSchema(released, "absent");
    released.exec("DROP TABLE connector_sent_messages");
    released.close();

    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const db = new Database(file);
    expect(migrate.migrateWorkItemsSchema(db, "current").rebuilt).toBe(false);
    expect(shape(storedSql(db))).toBe(shape(schema.CONNECTOR_SENT_MESSAGES_TABLE_DDL));
    db.close();
  });
});

describe("recordSender and senderOf", () => {
  it("keep a message's sender apart by connector, bot and chat", () => {
    const chat = { connector: "telegram", bot: "1", channel: "1" };
    sentBy.recordSender(chat, "7", { employee: "dev", labelled: true, boards: ["vault"] });
    sentBy.recordSender({ ...chat, channel: "2" }, "7", { employee: "writer", labelled: false, boards: [] });

    expect(sentBy.senderOf(chat, "7")).toEqual({ employee: "dev", labelled: true, boards: ["vault"] });
    expect(sentBy.senderOf({ ...chat, channel: "2" }, "7")).toEqual({ employee: "writer", labelled: false, boards: [] });
    expect(sentBy.senderOf({ ...chat, connector: "telegram-two" }, "7")).toBeUndefined();
    expect(sentBy.senderOf({ ...chat, bot: "2" }, "7")).toBeUndefined();
    expect(sentBy.senderOf(chat, "8")).toBeUndefined();
  });

  it("say that the boards are not known, never that there are none, of a row that does not say", async () => {
    const chat = { connector: "telegram", bot: "1", channel: "3" };
    const { initDb } = await import("../../../shared/db.js");
    for (const stored of [null, "", "{}", "[1]", "vault"]) {
      sentBy.recordSender(chat, "7", { employee: "dev", labelled: false, boards: null });
      if (stored !== null) initDb().prepare("UPDATE connector_sent_messages SET boards = ? WHERE channel = '3'").run(stored);
      expect(sentBy.senderOf(chat, "7")).toEqual({ employee: "dev", labelled: false, boards: null });
    }
  });
});
