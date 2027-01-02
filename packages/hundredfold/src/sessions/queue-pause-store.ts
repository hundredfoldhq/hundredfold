// Which queue lanes are paused, and when each was last resumed, as `meta` rows, so that both outlast the gateway
// process. `SessionQueue` holds the paused set in memory and is the only writer; the session manager hands it what is stored.
import { initDb } from "../shared/db.js";

const PAUSED = "queue-paused:";
const RESUMED = "queue-resumed:";

function put(key: string): void {
  initDb().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, new Date().toISOString());
}

function drop(key: string): void {
  initDb().prepare("DELETE FROM meta WHERE key = ?").run(key);
}

export function storeLanePause(sessionKey: string): void {
  put(`${PAUSED}${sessionKey}`);
}

export function storeLaneResume(sessionKey: string): void {
  drop(`${PAUSED}${sessionKey}`);
  put(`${RESUMED}${sessionKey}`);
}

/** Forget both, for a lane whose chat is gone. */
export function forgetLanePause(sessionKey: string): void {
  drop(`${PAUSED}${sessionKey}`);
  drop(`${RESUMED}${sessionKey}`);
}

/** When the lane's last pause ended, in epoch milliseconds; 0 if none has. */
export function laneResumedAt(sessionKey: string): number {
  const at = initDb().prepare("SELECT value FROM meta WHERE key = ?").pluck().get(`${RESUMED}${sessionKey}`) as string | undefined;
  return at ? Date.parse(at) : 0;
}

export function storedPausedLanes(): string[] {
  const keys = initDb().prepare("SELECT key FROM meta WHERE substr(key, 1, ?) = ?").pluck().all(PAUSED.length, PAUSED) as string[];
  return keys.map((key) => key.slice(PAUSED.length));
}
