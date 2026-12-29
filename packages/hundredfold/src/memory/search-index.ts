import type { Database } from "better-sqlite3";
import { healSearchIndexes } from "../work-items/search-index.js";
import { MEMORY_FTS_STATEMENTS } from "./schema.js";

/**
 * Without FTS5's `secure-delete`, deleted and replaced words stay in the index's data blocks, where a query no longer
 * finds them. The option is stored in the index, so it is set wherever the index was made, and only when it is not set.
 */
function keepNoDeletedWords(db: Database): void {
  if (db.prepare("SELECT v FROM memory_entries_fts_config WHERE k = 'secure-delete'").pluck().get() === 1) return;
  db.exec("INSERT INTO memory_entries_fts(memory_entries_fts, rank) VALUES ('secure-delete', 1)");
}

/** Word search's index, derived from `memory_entries` and healed at boot like the Todo index. */
export function migrateMemorySearchIndex(db: Database): void {
  healSearchIndexes(db, [{ table: "memory_entries_fts", statements: MEMORY_FTS_STATEMENTS }]);
  keepNoDeletedWords(db);
}

/** Where the marker goes: no entry has this rowid, since SQLite numbers rows from 1. */
const MARKER_ROWID = -1;
const MARKER_TEXT = "marker";

/**
 * For a delete for good. `secure-delete` takes a word out of the index's data blocks, but a word that keyed one of its
 * pages stays in `memory_entries_fts_idx`. `optimize` writes the index again, keys and all, but only where it has two
 * segments or more to merge: an index already in one is left as it is. A marker row, added and taken out again, makes
 * the other. It reads the whole index, which a step this rare can afford. Call in the transaction that deleted the row,
 * so that no one else ever sees the marker.
 */
export function forgetDeletedWords(db: Database): void {
  db.prepare("INSERT INTO memory_entries_fts(rowid, text) VALUES (?, ?)").run(MARKER_ROWID, MARKER_TEXT);
  db.prepare("INSERT INTO memory_entries_fts(memory_entries_fts, rowid, text) VALUES ('delete', ?, ?)").run(MARKER_ROWID, MARKER_TEXT);
  db.exec("INSERT INTO memory_entries_fts(memory_entries_fts) VALUES ('optimize')");
}
