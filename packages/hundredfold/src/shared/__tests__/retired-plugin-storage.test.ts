import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-plugin-storage-"));
process.env.HUNDREDFOLD_HOME = home;
fs.mkdirSync(path.join(home, "sessions"), { recursive: true });

const { __closeDbForTest, initDb } = await import("../db.js");

/** Every table and index but the dropped one, and each table's rows. */
function contents() {
  const db = initDb();
  const names = db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE '%plugin_kv%' ORDER BY name").pluck().all() as string[];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'plugin_kv' ORDER BY name").pluck().all() as string[];
  return { names, rows: tables.map((table) => [table, db.prepare(`SELECT COUNT(*) FROM "${table}"`).pluck().get()]) };
}

const hasPluginStore = () => initDb().prepare("SELECT 1 FROM sqlite_master WHERE name = 'plugin_kv'").get() !== undefined;

describe("the plugin store's table", () => {
  it("is dropped with its rows, nothing else changes, and a second start changes nothing", () => {
    initDb();
    __closeDbForTest();
    const db = initDb(); // a second start: what is written once per database has been
    db.exec("CREATE TABLE plugin_kv (plugin_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (plugin_id, key))");
    db.prepare("INSERT INTO plugin_kv VALUES ('inbox', 'messages', '[]')").run();
    db.prepare("INSERT INTO app_kv VALUES ('pantry', 'k', '1')").run();
    const before = contents();

    __closeDbForTest();
    expect(hasPluginStore()).toBe(false);
    expect(contents()).toEqual(before);

    __closeDbForTest();
    expect(hasPluginStore()).toBe(false);
    expect(contents()).toEqual(before);
  });

  it("is not made on a new instance", () => {
    expect(hasPluginStore()).toBe(false);
  });
});
