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

/**
 * For a delete for good. `secure-delete` takes a word out of the index's data blocks, but a word that keyed one of its
 * pages stays in `memory_entries_fts_idx`. Only building the index again drops it. Call in the transaction that deleted
 * the row. It reads every entry, which a step this rare can afford.
 */
export function forgetDeletedWords(db: Database): void {
  db.exec("INSERT INTO memory_entries_fts(memory_entries_fts) VALUES ('rebuild')");
}
