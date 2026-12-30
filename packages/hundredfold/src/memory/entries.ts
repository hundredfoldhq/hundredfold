import type { Database } from "better-sqlite3";
import { queueDelete } from "./outbox.js";
import { namespaceOf } from "./stores.js";
import { staleSuggestions } from "./suggestions.js";
import { strengthAt } from "./strength.js";
import type { ArchivedReason, EntryKind, MemoryEntry, StoreId, WriterKind } from "./types.js";

/** A row of `memory_entries`. */
export interface EntryRow {
  id: string;
  store: StoreId;
  text: string;
  kind: EntryKind;
  writer_kind: WriterKind;
  writer: string | null;
  session_id: string | null;
  todo_id: string | null;
  deposited: number;
  created_at: string;
  updated_at: string;
  version: number;
  strength_base: number;
  strength_at: string;
  recall_count: number;
  last_recalled_at: string | null;
  pinned_at: string | null;
  pinned_by: string | null;
  archived_at: string | null;
  archived_reason: ArchivedReason | null;
  moved_from: StoreId | null;
  index_ref: string | null;
  index_state: "pending" | "indexed" | "none";
}

export function findEntry(db: Database, id: string): EntryRow | undefined {
  return db.prepare("SELECT * FROM memory_entries WHERE id = ?").get(id) as EntryRow | undefined;
}

/** `stores` are the ones the caller may use: a store it was moved out of is named only when it is one of them. */
export function toEntry(row: EntryRow, stores: readonly StoreId[], now: Date): MemoryEntry {
  return {
    id: row.id,
    store: row.store,
    text: row.text,
    kind: row.kind,
    writer: { kind: row.writer_kind, id: row.writer },
    sessionId: row.session_id,
    todoId: row.todo_id,
    deposited: row.deposited === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
    strength: strengthAt(row, now),
    recallCount: row.recall_count,
    lastUsedAt: row.last_recalled_at,
    pinned: row.pinned_at !== null,
    archivedAt: row.archived_at,
    archivedReason: row.archived_reason,
    movedFrom: row.moved_from !== null && stores.includes(row.moved_from) ? row.moved_from : null,
    indexed: row.index_state === "indexed",
  };
}

/**
 * Archive a live entry: it leaves recall, loses its pin and its copy in the backend. The reference is cleared in the
 * same transaction that queues the delete, so a later put always adds. What was suggested about it no longer stands.
 * Call inside a transaction.
 */
export function archiveRow(db: Database, row: EntryRow, reason: ArchivedReason, now: Date): void {
  const at = now.toISOString();
  db.prepare(
    `UPDATE memory_entries SET archived_at = ?, archived_reason = ?, pinned_at = NULL, pinned_by = NULL,
       index_ref = NULL, index_state = 'none', version = version + 1, updated_at = ? WHERE id = ?`,
  ).run(at, reason, at, row.id);
  staleSuggestions(db, row.id);
  if (row.index_ref !== null) {
    queueDelete(db, { entryId: row.id, ref: row.index_ref, namespace: namespaceOf(db, row.store) }, now);
  }
}
