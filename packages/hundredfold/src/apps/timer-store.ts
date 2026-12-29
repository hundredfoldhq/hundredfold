import { randomUUID } from "node:crypto";
import { initDb } from "../shared/db.js";
import type { Origin } from "./protocol.js";

/** The `app_timers` rows. `fired_at` is when a row finished: fired, or cancelled. */

export const MAX_ARMED_TIMERS = 100;
const KEPT_FOR_MS = 7 * 24 * 60 * 60_000;
const NONE: ReadonlySet<string> = new Set();

/** A timer as the app sees it (contract §5). */
export interface TimerInfo {
  key: string;
  fn: string;
  dueAt: number;
  payload: unknown;
  origin?: Origin;
  /** It was interrupted and waits to fire again. It can share its key with an armed one. */
  interrupted?: true;
}

export interface TimerRow {
  id: string;
  appId: string;
  key: string;
  fn: string;
  /** JSON, or null when the timer was set with no payload. */
  payload: string | null;
  dueAt: number;
  origin: string | null;
  status: "armed" | "firing";
  /** Set when the row is a side session's result on its way to the callback `fn`, not a timer. */
  sessionId: string | null;
}

export interface NewTimer {
  key?: string;
  fn: string;
  payload?: unknown;
  dueAt: number;
  origin?: Origin;
}

const COLUMNS = "id, app_id AS appId, key, fn, payload, due_at AS dueAt, origin, status, session_id AS sessionId";

export function infoOf(row: Pick<TimerRow, "key" | "fn" | "dueAt" | "payload" | "origin">): TimerInfo {
  return {
    key: row.key,
    fn: row.fn,
    dueAt: row.dueAt,
    payload: row.payload === null ? undefined : JSON.parse(row.payload),
    ...(row.origin === null ? {} : { origin: JSON.parse(row.origin) as Origin }),
  };
}

/** Arm a timer, replacing what `cancelTimer` would cancel under its key. */
export function insertTimer(appId: string, timer: NewTimer, now: number, calling = NONE): TimerInfo {
  const db = initDb();
  const row = {
    key: timer.key ?? randomUUID().replace(/-/g, "").slice(0, 12),
    fn: timer.fn,
    payload: timer.payload === undefined ? null : JSON.stringify(timer.payload),
    dueAt: Math.round(timer.dueAt),
    origin: timer.origin ? JSON.stringify(timer.origin) : null,
  };
  db.transaction(() => {
    cancelTimer(appId, row.key, now, calling);
    const armed = db.prepare("SELECT COUNT(*) FROM app_timers WHERE app_id = ? AND status = 'armed' AND session_id IS NULL").pluck().get(appId) as number;
    if (armed >= MAX_ARMED_TIMERS) throw new Error(`an app may have at most ${MAX_ARMED_TIMERS} armed timers`);
    db.prepare("INSERT INTO app_timers (id, app_id, key, fn, payload, due_at, origin, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'armed')")
      .run(randomUUID(), appId, row.key, row.fn, row.payload, row.dueAt, row.origin);
  })();
  return infoOf(row);
}

/** Cancel the armed timer of a key, and one that was interrupted and waits to fire again. A row in `calling` is being run
 *  now, and finishes on its own. */
export function cancelTimer(appId: string, key: string, now: number, calling = NONE): boolean {
  const sql = `UPDATE app_timers SET status = 'cancelled', fired_at = ?
    WHERE app_id = ? AND key = ? AND session_id IS NULL AND status IN ('armed', 'firing') AND id NOT IN (SELECT value FROM json_each(?))`;
  return initDb().prepare(sql).run(now, appId, key, JSON.stringify([...calling])).changes > 0;
}

/** The timers still to fire, soonest first: what `cancelTimer` can cancel. A row in `calling` is being run now. */
export function listTimers(appId: string, calling = NONE): TimerInfo[] {
  const sql = `SELECT ${COLUMNS} FROM app_timers
    WHERE app_id = ? AND session_id IS NULL AND status IN ('armed', 'firing') AND id NOT IN (SELECT value FROM json_each(?))
    ORDER BY due_at, key`;
  const rows = initDb().prepare(sql).all(appId, JSON.stringify([...calling])) as TimerRow[];
  return rows.map((row) => ({ ...infoOf(row), ...(row.status === "firing" ? { interrupted: true as const } : {}) }));
}

/** Keep a side session's result until its callback has had it. */
export function insertCallback(appId: string, callback: { fn: string; sessionId: string; result: unknown; origin?: Origin }, now: number): void {
  const sql = "INSERT INTO app_timers (id, app_id, key, fn, payload, due_at, origin, status, session_id) VALUES (?, ?, '', ?, ?, ?, ?, 'armed', ?)";
  const origin = callback.origin ? JSON.stringify(callback.origin) : null;
  initDb().prepare(sql).run(randomUUID(), appId, callback.fn, JSON.stringify(callback.result), now, origin, callback.sessionId);
}

/** The side sessions whose results the app has still to be handed. */
export function pendingResults(appId: string): string[] {
  const sql = "SELECT session_id FROM app_timers WHERE app_id = ? AND session_id IS NOT NULL AND status IN ('armed', 'firing')";
  return initDb().prepare(sql).pluck().all(appId) as string[];
}

/** Give up on a row that has not finished. */
export function dropRow(id: string, now: number): void {
  initDb().prepare("UPDATE app_timers SET status = 'cancelled', fired_at = ? WHERE id = ? AND status IN ('armed', 'firing')").run(now, id);
}

/** Every app's timers and results still to be delivered, soonest first. */
export function pendingTimers(): TimerRow[] {
  return initDb().prepare(`SELECT ${COLUMNS} FROM app_timers WHERE status IN ('armed', 'firing') ORDER BY due_at`).all() as TimerRow[];
}

/** Mark a due timer `firing` and give the firing its id, which it keeps however often it is run. Null when the row is no
 *  longer there to fire. */
export function claimFiring(id: string): string | null {
  const db = initDb();
  db.prepare("UPDATE app_timers SET status = 'firing', fire_id = COALESCE(fire_id, ?) WHERE id = ? AND status IN ('armed', 'firing')").run(randomUUID(), id);
  return (db.prepare("SELECT fire_id FROM app_timers WHERE id = ? AND status = 'firing'").pluck().get(id) as string | undefined) ?? null;
}

export function finishFiring(id: string, fireId: string, error: string | null, now: number): void {
  initDb().prepare("UPDATE app_timers SET status = 'fired', error = ?, fired_at = ? WHERE id = ? AND fire_id = ? AND status = 'firing'").run(error, now, id, fireId);
}

export function pruneTimers(now: number): void {
  initDb().prepare("DELETE FROM app_timers WHERE status IN ('fired', 'cancelled') AND fired_at < ?").run(now - KEPT_FOR_MS);
}

/** The latest finished row of each function the app has run this way. Each step seeks in `app_timers_fired`, so the cost
 *  follows the number of functions, not of firings. */
export const LATEST_FIRED_SQL = `
WITH RECURSIVE names(fn) AS (
  SELECT MIN(fn) FROM app_timers WHERE app_id = @appId AND status = 'fired'
  UNION ALL
  SELECT (SELECT MIN(fn) FROM app_timers WHERE app_id = @appId AND status = 'fired' AND fn > names.fn) FROM names WHERE names.fn IS NOT NULL
)
SELECT t.fn, t.error, t.session_id AS sessionId FROM names JOIN app_timers t ON t.rowid =
  (SELECT rowid FROM app_timers WHERE app_id = @appId AND status = 'fired' AND fn = names.fn ORDER BY fired_at DESC LIMIT 1)`;

/** What the app's row says of its timers and callbacks: each function whose last run failed. */
export function timerWarnings(appId: string): string[] {
  const rows = initDb().prepare(LATEST_FIRED_SQL).all({ appId }) as Array<{ fn: string; error: string | null; sessionId: string | null }>;
  return rows.filter((row) => row.error !== null).map((row) => `${row.sessionId === null ? "timer" : "callback"} "${row.fn}" failed: ${row.error}`);
}
