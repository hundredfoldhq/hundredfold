/**
 * The page's search: what the index finds, then what the word search adds, held to the same condition as the list. Being
 * found here strengthens nothing (FR-025).
 */
import type { Database } from "better-sqlite3";
import type { EntryRow } from "./entries.js";
import { placeHits, type FoundHit } from "./index-search.js";
import type { Condition } from "./page-query.js";
import { combine } from "./recall.js";
import type { StoreId } from "./types.js";
import { searchTerms, wordSearch } from "./word-search.js";

/** A search answers no more than this, and has no further page. */
export const MAX_FOUND = 200;

export interface Searching {
  stores: readonly StoreId[];
  q: string;
  condition: Condition;
  /** Null when the index was not asked, or could not answer. */
  hits: readonly FoundHit[] | null;
  now: Date;
}

/** Those of the rows the condition matches, in the order they came. */
function matching(db: Database, { sql, params }: Condition, rows: readonly EntryRow[]): EntryRow[] {
  const ids = new Set(db.prepare(`SELECT id FROM memory_entries WHERE ${sql} AND id IN (SELECT value FROM json_each(@found))`)
    .pluck().all({ ...params, found: JSON.stringify(rows.map((row) => row.id)) }) as string[]);
  return rows.filter((row) => ids.has(row.id));
}

/** Best first. Call inside a transaction: a left-over copy the index still holds is queued for removal. */
export function searchPage(db: Database, { stores, q, condition, hits, now }: Searching): EntryRow[] {
  const indexed = hits ? matching(db, condition, placeHits(db, hits, { stores, projectId: null, now })).slice(0, MAX_FOUND) : [];
  const words = wordSearch(db, {
    stores,
    terms: searchTerms(q),
    projectTodoIds: [],
    pendingOnly: hits !== null && indexed.length >= MAX_FOUND,
    limit: MAX_FOUND + indexed.length,
    where: condition,
  });
  return combine(indexed, words, MAX_FOUND);
}
