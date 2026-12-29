import type { Database } from "better-sqlite3";
import { logger } from "../shared/logger.js";
import { TODO_ID_PATTERN } from "../work-items/id.js";
import { projectsOfTodos } from "../work-items/project-membership.js";
import type { MemoryBackend, MemoryHit } from "./backend/types.js";
import { findEntry, type EntryRow } from "./entries.js";
import { queueDelete } from "./outbox.js";
import { namespaceOf } from "./stores.js";
import { strengthAt } from "./strength.js";
import type { EntryKind, StoreId } from "./types.js";

/** An index hit with the namespace it was found in. */
export type FoundHit = MemoryHit & { namespace: string };

/** How many times the limit the index is asked for: it may filter by store after it has ranked (research R3). */
const OVER_FETCH = 3;
/** An index hit of the session's own project (plan M18). */
const PROJECT_BOOST = 1.15;
/** How many stores the index is asked about at once, so that a search of them all is not a call to each together. */
const SEARCHES_AT_ONCE = 4;
/** How long the index has for the whole of a search, however many stores that asks about: as long as one call has. */
export const SEARCH_TIME_MS = 10_000;

/** `ask` of each item, a few at a time and answered in the items' order. After one fails, or the time is up, no other is begun. */
async function fewAtATime<T, R>(items: readonly T[], ask: (item: T) => Promise<R>): Promise<R[]> {
  const answers = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const inTurn = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const at = next++;
      try {
        answers[at] = await ask(items[at]!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  let timer: NodeJS.Timeout | undefined;
  const timeUp = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      failed = true;
      reject(new Error("the time for this search is up"));
    }, SEARCH_TIME_MS);
  });
  try {
    await Promise.race([Promise.all(Array.from({ length: Math.min(SEARCHES_AT_ONCE, items.length) }, inTurn)), timeUp]);
  } finally {
    clearTimeout(timer);
  }
  return answers;
}

/**
 * Ask the index about each store. Null when it cannot answer, so that the caller searches words alone. The error is
 * not logged: it may quote the query.
 */
export async function searchIndex(
  db: Database,
  backend: MemoryBackend | null,
  ask: { stores: readonly StoreId[]; query: string; limit: number },
): Promise<FoundHit[] | null> {
  if (!backend) return null;
  const namespaces = ask.stores.map((store) => namespaceOf(db, store)).filter((namespace): namespace is string => namespace !== null);
  try {
    const found = await fewAtATime(namespaces, async (namespace) =>
      (await backend.search(namespace, ask.query, ask.limit * OVER_FETCH)).map((hit) => ({ ...hit, namespace })));
    return found.flat();
  } catch {
    logger.warn("memory: the index could not be searched, so recall used a word search alone");
    return null;
  }
}

/** Whether a copy no row refers to is one this instance made and no longer wants (contracts/backend.md). */
function isLeftOver(db: Database, hit: FoundHit): boolean {
  if (!hit.entryId) return false;
  const row = findEntry(db, hit.entryId);
  // A row that is gone was deleted for good here, or the copy is another instance's and stays.
  if (!row) return db.prepare("SELECT 1 FROM memory_activity WHERE entry_id = ? AND action = 'delete'").get(hit.entryId) !== undefined;
  if (row.index_state === "indexed") return true;
  // While a row is pending the hit may be the copy being recorded.
  return row.archived_at !== null && !db.prepare("SELECT 1 FROM memory_index_jobs WHERE entry_id = ?").get(hit.entryId);
}

/** The project of each Todo the rows came from, read live. */
function projectIds(rows: readonly EntryRow[]): Map<string, string | null> {
  const todos = [...new Set(rows.flatMap((row) => (row.todo_id && TODO_ID_PATTERN.test(row.todo_id) ? [row.todo_id] : [])))];
  return new Map([...projectsOfTodos(todos)].map(([todo, project]) => [todo, project?.id ?? null]));
}

export interface Placing {
  stores: readonly StoreId[];
  kind?: EntryKind;
  /** The session's own project, or null. */
  projectId: string | null;
  now: Date;
}

/** Whether the row places a hit where it was asked for. The row decides, whatever namespace the hit came from. */
const isAsked = (row: EntryRow, { stores, kind }: Placing): boolean =>
  row.archived_at === null && stores.includes(row.store) && (!kind || row.kind === kind);

/**
 * The entries behind the hits, best first: the backend's score × (0.7 + 0.3 × strength), more for the session's own
 * project. A hit counts only through `memory_entries.index_ref`, and only when that row is in a store asked for. A copy
 * left over from an earlier put is queued for removal. Call inside a transaction.
 */
export function placeHits(db: Database, hits: readonly FoundHit[], placing: Placing): EntryRow[] {
  const byRef = db.prepare("SELECT * FROM memory_entries WHERE index_ref = ?");
  const found = new Map<string, { row: EntryRow; score: number }>();
  for (const hit of hits) {
    const row = byRef.get(hit.ref) as EntryRow | undefined;
    if (!row) {
      if (isLeftOver(db, hit)) queueDelete(db, { entryId: null, ref: hit.ref, namespace: hit.namespace }, placing.now);
    } else if (isAsked(row, placing)) {
      found.set(row.id, { row, score: Math.max(hit.score, found.get(row.id)?.score ?? hit.score) });
    }
  }
  const projects = placing.projectId ? projectIds([...found.values()].map((hit) => hit.row)) : new Map<string, string | null>();
  const weight = ({ row, score }: { row: EntryRow; score: number }): number => {
    const boost = placing.projectId && projects.get(row.todo_id ?? "") === placing.projectId ? PROJECT_BOOST : 1;
    return score * (0.7 + 0.3 * strengthAt(row, placing.now)) * boost;
  };
  return [...found.values()]
    .map((hit) => ({ row: hit.row, weight: weight(hit) }))
    .sort((a, b) => b.weight - a.weight || b.row.created_at.localeCompare(a.row.created_at))
    .map((hit) => hit.row);
}
