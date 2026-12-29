import type { Database } from "better-sqlite3";
import type { EntryRow } from "./entries.js";
import type { EntryKind, StoreId } from "./types.js";

/** Each term costs a search of the whole index, so a query is searched by no more than these (SC-007). */
const MAX_TERMS = 8;

/**
 * The query's different words, split as the index's `unicode61` tokenizer splits. Of a long query the longest words
 * are kept, those of equal length in the query's order: the short ones are mostly those in every entry. Length, unlike
 * a count of matches, tells nothing of other stores (plan M17).
 */
export function searchTerms(query: string): string[] {
  const words = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean))];
  return words.length <= MAX_TERMS ? words : words.sort((a, b) => b.length - a.length).slice(0, MAX_TERMS);
}

export interface WordSearch {
  stores: readonly StoreId[];
  kind?: EntryKind;
  terms: readonly string[];
  /** The Todos of the session's own project: they break ties. */
  projectTodoIds: readonly string[];
  /** Only the entries still waiting to be indexed. */
  pendingOnly: boolean;
  limit: number;
  /** A condition over `memory_entries` that replaces "live, in these stores, of this kind", with its named values. */
  where?: { sql: string; params: Record<string, unknown> };
}

/** Add one to the count of every rowid in a comma-separated list. */
function countEach(list: string, counts: Uint8Array): void {
  let rowid = 0;
  for (let index = 0; index <= list.length; index += 1) {
    const digit = list.charCodeAt(index) - 48;
    if (digit >= 0 && digit <= 9) {
      rowid = rowid * 10 + digit;
    } else {
      counts[rowid]! += 1;
      rowid = 0;
    }
  }
}

/**
 * The rowids matching, by how many of the terms each holds: `tiers[n]` hold n of them. Counted here because SQLite's
 * `GROUP BY` over every term's matches costs several times as much, too much for common words over a large store
 * (SC-007).
 */
function tiersOf(db: Database, terms: readonly string[]): number[][] {
  const last = db.prepare("SELECT max(rowid) FROM memory_entries").pluck().get() as number | null;
  const counts = new Uint8Array((last ?? 0) + 1);
  const matches = db.prepare("SELECT group_concat(rowid) FROM memory_entries_fts WHERE memory_entries_fts MATCH ?").pluck();
  for (const term of terms) {
    const list = matches.get(`"${term}"`) as string | null;
    if (list) countEach(list, counts);
  }
  const tiers: number[][] = Array.from({ length: terms.length + 1 }, () => []);
  for (let rowid = 1; rowid < counts.length; rowid += 1) {
    if (counts[rowid]! > 0) tiers[counts[rowid]!]!.push(rowid);
  }
  return tiers;
}

function pendingRowids(db: Database, stores: readonly StoreId[]): Set<number> {
  const rows = db.prepare(
    "SELECT rowid FROM memory_entries WHERE index_state = 'pending' AND store IN (SELECT value FROM json_each(?))",
  ).pluck().all(JSON.stringify(stores)) as number[];
  return new Set(rows);
}

/** The first of one tier's rows that are live and where they were asked for. */
function placed(db: Database, search: WordSearch, rowids: readonly number[], limit: number): EntryRow[] {
  const where = search.where?.sql
    ?? `e.store IN (SELECT value FROM json_each(?)) AND e.archived_at IS NULL ${search.kind ? "AND e.kind = ?" : ""}`;
  const asked = search.where ? [] : [JSON.stringify(search.stores), ...(search.kind ? [search.kind] : [])];
  const sql = `SELECT e.* FROM json_each(?) AS matched CROSS JOIN memory_entries e ON e.rowid = matched.value
    WHERE ${where}
    ORDER BY coalesce(e.todo_id IN (SELECT value FROM json_each(?)), 0) DESC, e.created_at DESC, e.rowid DESC
    LIMIT ?`;
  return db.prepare(sql).all(
    JSON.stringify(rowids),
    ...asked,
    JSON.stringify(search.projectTodoIds),
    limit,
    ...(search.where ? [search.where.params] : []),
  ) as EntryRow[];
}

/**
 * Live entries holding any term: by how many different terms they hold, then the session's project, then newest.
 * FTS5's own score is never used, since it counts over the whole table and so over stores the caller cannot read
 * (plan M17).
 */
export function wordSearch(db: Database, search: WordSearch): EntryRow[] {
  if (search.terms.length === 0 || search.stores.length === 0) return [];
  const only = search.pendingOnly ? pendingRowids(db, search.stores) : null;
  if (only?.size === 0) return [];
  const tiers = tiersOf(db, search.terms);
  const found: EntryRow[] = [];
  for (let held = search.terms.length; held > 0 && found.length < search.limit; held -= 1) {
    const tier = only ? tiers[held]!.filter((rowid) => only.has(rowid)) : tiers[held]!;
    if (tier.length > 0) found.push(...placed(db, search, tier, search.limit - found.length));
  }
  return found;
}
