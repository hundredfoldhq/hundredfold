import type { Database as DatabaseType } from 'better-sqlite3';
import { initDb } from '../shared/db.js';

/**
 * The busy sessions of a done top-level Todo, waiting to be archived.
 *
 * A session that is running, waiting or holding queued work when its Todo is
 * done is never interrupted: a row here says "archive it once it settles idle
 * with nothing queued", and the settle listener (`gateway/todo-done-archive.ts`)
 * acts on it, re-checking that the Todo is still done and the session still
 * selected first. An explicit unarchive, the Todo leaving done, or the check
 * finding the session no longer selected deletes the row.
 *
 * A table of its own, created lazily and never in `REQUIRED_TABLE_SQL`, for the
 * same reason as `work_item_employee_sessions`: the boot verifier compares the
 * database's shape byte for byte, so only an additive table it does not know
 * about survives on an existing database. No foreign keys either: the check
 * treats a deleted session or Todo as "drop the row".
 */

export interface PendingArchive {
  sessionId: string;
  rootWorkItemId: string;
  requestedAt: string;
}

interface PendingRow {
  session_id: string;
  root_work_item_id: string;
  requested_at: string;
}

const ready = new WeakSet<DatabaseType>();

function table(): DatabaseType {
  const db = initDb();
  if (ready.has(db)) return db;
  db.exec(`CREATE TABLE IF NOT EXISTS session_archive_pending (
    session_id        TEXT PRIMARY KEY,
    root_work_item_id TEXT NOT NULL,
    requested_at      TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_archive_pending_root ON session_archive_pending(root_work_item_id)');
  ready.add(db);
  return db;
}

const toPending = (row: PendingRow): PendingArchive => ({
  sessionId: row.session_id, rootWorkItemId: row.root_work_item_id, requestedAt: row.requested_at,
});

/** Queue a busy session for archive; asking again keeps the first time and takes the newer root. */
export function addPendingArchive(sessionId: string, rootWorkItemId: string): void {
  table().prepare(`INSERT INTO session_archive_pending (session_id, root_work_item_id, requested_at) VALUES (?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET root_work_item_id = excluded.root_work_item_id`)
    .run(sessionId, rootWorkItemId, new Date().toISOString());
}

export function getPendingArchive(sessionId: string): PendingArchive | undefined {
  const row = table().prepare('SELECT * FROM session_archive_pending WHERE session_id = ?').get(sessionId) as PendingRow | undefined;
  return row ? toPending(row) : undefined;
}

export function deletePendingArchive(sessionId: string): boolean {
  return table().prepare('DELETE FROM session_archive_pending WHERE session_id = ?').run(sessionId).changes > 0;
}

/** Every row a Todo asked for: the Todo left done. */
export function deletePendingArchivesOfRoot(rootWorkItemId: string): number {
  return table().prepare('DELETE FROM session_archive_pending WHERE root_work_item_id = ?').run(rootWorkItemId).changes;
}

export function listPendingArchives(): PendingArchive[] {
  return (table().prepare('SELECT * FROM session_archive_pending ORDER BY requested_at, session_id').all() as PendingRow[]).map(toPending);
}
