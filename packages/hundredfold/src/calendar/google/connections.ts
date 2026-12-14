import type { Database as DatabaseType } from "better-sqlite3";

/** Reads and writes of `calendar_connections`: whose Google account a calendar syncs with, and how it is faring. */

export type ConnectionStatus = "ok" | "auth_expired" | "error";

export interface ReadCalendar {
  id: string;
  name: string;
  /** Read, but never blocks time (FR-069). */
  ignore?: boolean;
}

export interface GoogleConnection {
  owner: string;
  account: string;
  dedicatedCalendarId: string | null;
  readCalendars: ReadCalendar[];
  hideTitles: boolean;
  todoRules: Record<string, unknown>;
  status: ConnectionStatus;
  lastSyncAt: string | null;
  lastError: string | null;
}

interface Row {
  owner: string;
  account: string;
  dedicated_calendar_id: string | null;
  read_calendars: string;
  hide_titles: number;
  todo_rules: string;
  status: ConnectionStatus;
  last_sync_at: string | null;
  last_error: string | null;
}

export function readConnection(db: DatabaseType, owner: string): GoogleConnection | undefined {
  const row = db.prepare("SELECT * FROM calendar_connections WHERE owner = ?").get(owner) as Row | undefined;
  return row && {
    owner: row.owner,
    account: row.account,
    dedicatedCalendarId: row.dedicated_calendar_id,
    readCalendars: JSON.parse(row.read_calendars) as ReadCalendar[],
    hideTitles: row.hide_titles === 1,
    todoRules: JSON.parse(row.todo_rules) as Record<string, unknown>,
    status: row.status,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
  };
}

/**
 * Record a successful consent. The same account keeps its settings and sync state; another account starts
 * clean, since the calendar and event ids held for the old one name nothing in the new one.
 */
export function saveConnection(db: DatabaseType, owner: string, account: string): void {
  db.transaction(() => {
    const existing = readConnection(db, owner);
    if (existing && existing.account !== account) {
      db.prepare("DELETE FROM calendar_external_events WHERE owner = ?").run(owner);
      db.prepare("DELETE FROM calendar_connections WHERE owner = ?").run(owner);
    }
    db.prepare(
      `INSERT INTO calendar_connections (owner, provider, account, status) VALUES (?, 'google', ?, 'ok')
       ON CONFLICT (owner) DO UPDATE SET status = 'ok', last_error = NULL, told_error_at = NULL`,
    ).run(owner, account);
  }).immediate();
}

export function setConnectionError(db: DatabaseType, owner: string, status: "auth_expired" | "error", message: string): void {
  db.prepare("UPDATE calendar_connections SET status = ?, last_error = ? WHERE owner = ?").run(status, message, owner);
}

/** Clear a passing error once Google answers again. */
export function clearConnectionError(db: DatabaseType, owner: string): void {
  db.prepare(
    "UPDATE calendar_connections SET status = 'ok', last_error = NULL, told_error_at = NULL WHERE owner = ? AND status = 'error'",
  ).run(owner);
}

/** True for the one caller that gets to tell the owner about the current error. */
export function claimToldError(db: DatabaseType, owner: string, at: string): boolean {
  return db.prepare("UPDATE calendar_connections SET told_error_at = ? WHERE owner = ? AND told_error_at IS NULL")
    .run(at, owner).changes === 1;
}

/** Give the claim back when the message reached nobody. */
export function releaseToldError(db: DatabaseType, owner: string, at: string): void {
  db.prepare("UPDATE calendar_connections SET told_error_at = NULL WHERE owner = ? AND told_error_at = ?").run(owner, at);
}
