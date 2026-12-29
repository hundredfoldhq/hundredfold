/**
 * The page's search: the words and the index together, held to the same condition as the list. Being
 * found here strengthens nothing (FR-025).
 */
import type { Database } from "better-sqlite3";
import type { EntryRow } from "./entries.js";
import { placeHits, type FoundHit } from "./index-search.js";
import type { Condition } from "./page-query.js";
import { combine } from "./recall.js";
import type { StoreId } from "./types.js";
import { searchTerms, wordSearchApart } from "./word-search.js";

/** A search answers no more than this, and has no further page. */
export const MAX_FOUND = 200;

export interface Searching {
  stores: readonly StoreId[];
  q: string;
  condition: Condition;
  /** Null when the index was not asked, or could not answer. */
  hits: readonly FoundHit[] | null;
  now: Date;
  /** The page's size. */
  limit: number;
}

/** Those of the rows the condition matches, in the order they came. */
function matching(db: Database, { sql, params }: Condition, rows: readonly EntryRow[]): EntryRow[] {
  const ids = new Set(db.prepare(`SELECT id FROM memory_entries WHERE ${sql} AND id IN (SELECT value FROM json_each(@found))`)
    .pluck().all({ ...params, found: JSON.stringify(rows.map((row) => row.id)) }) as string[]);
  return rows.filter((row) => ids.has(row.id));
}

export interface Found {
  /** Everything found, at most {@link MAX_FOUND}: what `total` counts and another sort orders. */
  all: EntryRow[];
  /** The page by relevance. */
  best: EntryRow[];
}

/**
 * Entries holding every word come first, the index's best among them first. Then what the index finds near the query,
 * with room kept for entries holding only some of the words. The words are always searched, so an entry that holds them
 * is never lost behind the index's neighbours. Call inside a transaction: a left-over copy the index still holds is
 * queued for removal.
 */
export function searchPage(db: Database, { stores, q, condition, hits, now, limit }: Searching): Found {
  const indexed = hits ? matching(db, condition, placeHits(db, hits, { stores, projectId: null, now })) : [];
  const words = wordSearchApart(db, {
    stores,
    terms: searchTerms(q),
    projectTodoIds: [],
    pendingOnly: false,
    limit: MAX_FOUND,
    where: condition,
  }, indexed);
  // `holding` names the hits that hold every word, so what else holds them all is what the index did not find.
  const exact = [...indexed.filter((row) => words.holding.has(row.id)), ...words.every.filter((row) => !words.holding.has(row.id))];
  const inExact = new Set(exact.map((row) => row.id));
  const nearby = indexed.filter((row) => !words.holding.has(row.id));
  const some = words.some.filter((row) => !inExact.has(row.id));
  const first = (count: number): EntryRow[] =>
    exact.length >= count ? exact.slice(0, count) : [...exact, ...combine(nearby, some, count - exact.length)];
  return { all: first(MAX_FOUND), best: first(limit) };
}
