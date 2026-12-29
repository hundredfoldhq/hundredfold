import type { Database } from "better-sqlite3";

/**
 * The outbox between the record and the backend (data-model.md, `memory_index_jobs`). A job is written in the same
 * transaction as the row it follows; the indexer runs an entry's jobs oldest first, one at a time.
 */
function insertJob(db: Database, job: { entryId: string | null; op: "put" | "delete"; ref: string | null; namespace: string | null }, now: Date): void {
  const at = now.toISOString();
  db.prepare("INSERT INTO memory_index_jobs (entry_id, op, ref, namespace, attempts, next_at, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)")
    .run(job.entryId, job.op, job.ref, job.namespace, at, at);
}

/**
 * Queue the entry's current text for the index. A put reads the row when it runs, so several edits collapse into one:
 * nothing is added while the entry's last job is already a put. Whoever records a put's result and finds the row
 * changed must finish its own job before calling this, or the new job collapses into the finished one. False when it
 * collapsed.
 */
export function queuePut(db: Database, entryId: string, now: Date): boolean {
  const last = db.prepare("SELECT op FROM memory_index_jobs WHERE entry_id = ? ORDER BY id DESC LIMIT 1").pluck().get(entryId);
  if (last === "put") return false;
  insertPut(db, entryId, now);
  return true;
}

/** A put that never collapses, for a move: one already in flight is aimed at the store the entry is leaving. */
export function insertPut(db: Database, entryId: string, now: Date): void {
  insertJob(db, { entryId, op: "put", ref: null, namespace: null }, now);
}

/** Queue the removal of one copy in the backend, once. `entryId` is null for a ref no row has. */
export function queueDelete(db: Database, copy: { entryId: string | null; ref: string; namespace: string | null }, now: Date): void {
  if (db.prepare("SELECT 1 FROM memory_index_jobs WHERE ref = ? AND op = 'delete'").get(copy.ref)) return;
  insertJob(db, { ...copy, op: "delete" }, now);
}
