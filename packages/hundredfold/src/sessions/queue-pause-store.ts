// Which queue lanes are paused, as `meta` rows, so that a pause outlasts the gateway process.
// `SessionQueue` holds the same set in memory and is the only writer; the session manager hands it what is stored.
import { initDb } from "../shared/db.js";

const KEY_PREFIX = "queue-paused:";

export function storeLanePause(sessionKey: string): void {
  initDb().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(`${KEY_PREFIX}${sessionKey}`, new Date().toISOString());
}

export function clearStoredLanePause(sessionKey: string): void {
  initDb().prepare("DELETE FROM meta WHERE key = ?").run(`${KEY_PREFIX}${sessionKey}`);
}

export function storedPausedLanes(): string[] {
  const keys = initDb().prepare("SELECT key FROM meta WHERE substr(key, 1, ?) = ?").pluck().all(KEY_PREFIX.length, KEY_PREFIX) as string[];
  return keys.map((key) => key.slice(KEY_PREFIX.length));
}
