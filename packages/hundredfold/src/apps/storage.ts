import { initDb } from "../shared/db.js";

/**
 * The key/value store one app sees. Every method is bound to the app it was made for, so no call takes an id: an app
 * cannot name another app's namespace because there is nowhere in this interface to put one.
 */
export interface AppStorage {
  /** The stored value, or undefined when this app has never written that key. */
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  /** This app's keys, alphabetical. */
  keys(): string[];
}

export function appStorage(id: string): AppStorage {
  return {
    get(key) {
      const row = initDb().prepare("SELECT value FROM app_kv WHERE app_id = ? AND key = ?").pluck().get(id, key) as string | undefined;
      return row === undefined ? undefined : JSON.parse(row);
    },
    set(key, value) {
      const encoded = JSON.stringify(value);
      if (encoded === undefined) {
        // JSON.stringify returns undefined for undefined, functions and symbols. Saying so beats better-sqlite3's
        // "Invalid value" on the bind below.
        throw new TypeError(`app storage values must be JSON-serializable; set("${key}") got ${typeof value}`);
      }
      initDb()
        .prepare("INSERT INTO app_kv (app_id, key, value) VALUES (?, ?, ?) ON CONFLICT(app_id, key) DO UPDATE SET value = excluded.value")
        .run(id, key, encoded);
    },
    delete(key) {
      initDb().prepare("DELETE FROM app_kv WHERE app_id = ? AND key = ?").run(id, key);
    },
    keys() {
      return initDb().prepare("SELECT key FROM app_kv WHERE app_id = ? ORDER BY key").pluck().all(id) as string[];
    },
  };
}
