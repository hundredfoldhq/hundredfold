import type { Database } from "better-sqlite3";
import { projectIdOfTodo, todoIdsInProject } from "../work-items/project-membership.js";
import type { MemoryBackend } from "./backend/types.js";
import { toEntry, type EntryRow } from "./entries.js";
import { placeHits, searchIndex, type FoundHit, type Placing } from "./index-search.js";
import { checkKind, MemoryError, type EntryKind, type MemoryEntry, type StoreId } from "./types.js";
import { searchTerms, wordSearch } from "./word-search.js";

export const DEFAULT_RECALL_LIMIT = 8;
export const MAX_RECALL_LIMIT = 25;

export interface RecallInput {
  /** The stores to search, as the caller resolved them. Nothing outside them is answered. */
  stores: readonly StoreId[];
  query: string;
  kind?: EntryKind;
  /** 1 to 25, by default 8. */
  limit?: number;
  /** The Todo the session started on: entries of its project are preferred, none is left out for its project. */
  todoId?: string | null;
}

export interface RecallResult {
  entries: MemoryEntry[];
  /** The stores searched. */
  stores: StoreId[];
  /** True when the answer came from a word search alone. */
  degraded: boolean;
}

/** Refuse a request that asks badly, before anything is looked up. Answers its limit. */
export function checkedLimit(input: Pick<RecallInput, "query" | "kind" | "limit">): number {
  const limit = input.limit ?? DEFAULT_RECALL_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RECALL_LIMIT) {
    throw new MemoryError("bad_request", `limit must be a whole number from 1 to ${MAX_RECALL_LIMIT}`);
  }
  if (typeof input.query !== "string" || input.query.trim() === "") throw new MemoryError("bad_request", "query is required");
  if (input.kind !== undefined) checkKind(input.kind);
  return limit;
}

/**
 * What the index found, then what the word search adds. When the index alone would fill the answer, matching entries
 * still waiting to be indexed take at most a quarter of its last places (rounded up), and one index hit always stays.
 */
export function combine(indexed: readonly EntryRow[], words: readonly EntryRow[], limit: number): EntryRow[] {
  const full = indexed.length >= limit;
  const quota = full ? Math.min(Math.ceil(limit / 4), limit - 1) : 0;
  const head = indexed.slice(0, limit - quota);
  const inHead = new Set(head.map((row) => row.id));
  // A hit ranked below the head can still be added, as an edited entry waiting for its new words to be indexed.
  const added = words.filter((row) => !inHead.has(row.id)).slice(0, full ? quota : limit - head.length);
  const inAdded = new Set(added.map((row) => row.id));
  const rest = indexed.slice(head.length).filter((row) => !inAdded.has(row.id)).slice(0, limit - head.length - added.length);
  return [...head, ...rest, ...added];
}

/** A session's recall of an entry that was returned to it makes it strong again. */
function strengthen(db: Database, rows: readonly EntryRow[], now: Date): void {
  db.prepare(
    `UPDATE memory_entries SET strength_base = 1, strength_at = @at, last_recalled_at = @at, recall_count = recall_count + 1
      WHERE id IN (SELECT value FROM json_each(@ids))`,
  ).run({ at: now.toISOString(), ids: JSON.stringify(rows.map((row) => row.id)) });
}

function answer(db: Database, input: RecallInput, hits: FoundHit[] | null, at: { limit: number; now: Date }): RecallResult {
  const stores = [...new Set(input.stores)];
  const projectId = input.todoId ? projectIdOfTodo(db, input.todoId) : null;
  const placing: Placing = { stores, kind: input.kind, projectId, now: at.now };
  const indexed = hits ? placeHits(db, hits, placing) : [];
  const words = wordSearch(db, {
    stores,
    kind: input.kind,
    terms: searchTerms(input.query),
    projectTodoIds: projectId ? todoIdsInProject(db, projectId) : [],
    pendingOnly: hits !== null && indexed.length >= at.limit,
    limit: at.limit + indexed.length,
  });
  const rows = combine(indexed, words, at.limit);
  strengthen(db, rows, at.now);
  // The strength each had when it was found, with this recall already counted.
  return {
    entries: rows.map((row) => ({ ...toEntry(row, stores, at.now), recallCount: row.recall_count + 1, lastUsedAt: at.now.toISOString() })),
    stores,
    degraded: hits === null,
  };
}

/**
 * Recall from the stores the caller names. The index is asked first and only it is awaited: everything read and
 * written from the record then happens in one transaction, against the rows as they are by then.
 */
export async function recallEntries(
  db: Database,
  deps: { backend: () => MemoryBackend | null; now: () => Date },
  input: RecallInput,
): Promise<RecallResult> {
  const limit = checkedLimit(input);
  const hits = await searchIndex(db, deps.backend(), { stores: [...new Set(input.stores)], query: input.query, limit });
  return db.transaction(() => answer(db, input, hits, { limit, now: deps.now() })).immediate();
}
