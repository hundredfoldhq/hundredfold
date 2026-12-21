import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// HUNDREDFOLD_HOME before anything reaches paths.js, which reads it once.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-storage-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

let appStorage: typeof import("../storage.js").appStorage;
let initDb: typeof import("../../shared/db.js").initDb;

beforeAll(async () => {
  ({ appStorage } = await import("../storage.js"));
  ({ initDb } = await import("../../shared/db.js"));
});

describe("app storage", () => {
  it("keeps each app's keys to itself", () => {
    appStorage("one").set("k", { a: 1 });
    appStorage("two").set("k", "other");
    expect(appStorage("one").get("k")).toEqual({ a: 1 });
    expect(appStorage("two").get("k")).toBe("other");
    expect(appStorage("three").get("k")).toBeUndefined();
  });

  it("overwrites, deletes, and lists keys alphabetically", () => {
    const storage = appStorage("lister");
    storage.set("b", 1);
    storage.set("a", 1);
    storage.set("b", 2);
    expect(storage.keys()).toEqual(["a", "b"]);
    expect(storage.get("b")).toBe(2);
    storage.delete("a");
    expect(storage.keys()).toEqual(["b"]);
  });

  it("refuses a value that is not JSON, naming the key", () => {
    expect(() => appStorage("bad").set("fn", () => 1)).toThrow(/set\("fn"\)/);
    expect(() => appStorage("bad").set("nothing", undefined)).toThrow(/JSON-serializable/);
    expect(appStorage("bad").keys()).toEqual([]);
  });

  it("lives in the database, in a table the migration creates, beside the plugin store", () => {
    const tables = initDb().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('app_kv', 'plugin_kv')").pluck().all() as string[];
    expect(tables.sort()).toEqual(["app_kv", "plugin_kv"]);
  });
});
