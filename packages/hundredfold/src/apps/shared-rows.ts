import type Database from "better-sqlite3";
import { initDb } from "../shared/db.js";
import type { SharedKind } from "./shared-types.js";

/** Shared data's rows. Statements are prepared once: a busy app writes thousands of times a second. */

export interface KeyRow {
  key: string;
  kind: SharedKind;
  value: string | null;
}

export interface ItemRow {
  key: string;
  itemId: string;
  pos: number | null;
  value: string;
  updatedAt: number;
}

export interface VersionRow {
  version: number;
  bytes: number;
}

type Statement = Database.Statement<unknown[], unknown>;

export interface SharedRows {
  keys: Statement;
  items: Statement;
  version: Statement;
  insertKey: Statement;
  setValue: Statement;
  putItem: Statement;
  setPos: Statement;
  deleteItem: Statement;
  clearItems: Statement;
  setVersion: Statement;
  transaction: (work: () => void) => void;
}

function prepare(db: Database.Database): SharedRows {
  return {
    keys: db.prepare("SELECT key, kind, value FROM app_shared WHERE app_id = ? ORDER BY rowid"),
    // A map's rows have no position, so they keep the order they were first written in.
    items: db.prepare("SELECT key, item_id AS itemId, pos, value, updated_at AS updatedAt FROM app_shared_items WHERE app_id = ? ORDER BY key, pos, rowid"),
    version: db.prepare("SELECT version, bytes FROM app_shared_version WHERE app_id = ?"),
    insertKey: db.prepare("INSERT OR IGNORE INTO app_shared (app_id, key, kind, value, updated_at) VALUES (?, ?, ?, NULL, ?)"),
    setValue: db.prepare("UPDATE app_shared SET value = ?, updated_at = ? WHERE app_id = ? AND key = ?"),
    putItem: db.prepare(
      "INSERT INTO app_shared_items (app_id, key, item_id, pos, value, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(app_id, key, item_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    ),
    setPos: db.prepare("UPDATE app_shared_items SET pos = ? WHERE app_id = ? AND key = ? AND item_id = ?"),
    deleteItem: db.prepare("DELETE FROM app_shared_items WHERE app_id = ? AND key = ? AND item_id = ?"),
    clearItems: db.prepare("DELETE FROM app_shared_items WHERE app_id = ? AND key = ?"),
    setVersion: db.prepare("INSERT INTO app_shared_version (app_id, version, bytes) VALUES (?, ?, ?) ON CONFLICT(app_id) DO UPDATE SET version = excluded.version, bytes = excluded.bytes"),
    transaction: db.transaction((work: () => void) => work()),
  };
}

const prepared = new WeakMap<Database.Database, SharedRows>();

export function sharedRows(): SharedRows {
  const db = initDb();
  let statements = prepared.get(db);
  if (!statements) {
    statements = prepare(db);
    prepared.set(db, statements);
  }
  return statements;
}
