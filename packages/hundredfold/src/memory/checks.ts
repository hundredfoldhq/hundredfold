/**
 * The background checks that raise suggestions (research R7, R8): entries of shared stores that look personal, and
 * deposits that say what an older entry of the same store says. `memory_checks` holds which version of each entry was
 * looked at, so a check picks up where it stopped and looks again at what has changed. Nothing here runs in a request:
 * a depositor is answered before anything is compared, and learns nothing of it. An entry's text goes to the memory
 * backend and nowhere else (FR-045), and a check writes no Activity and announces nothing.
 */
import type { Database } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { isPrivateStore } from "./access.js";
import { MemoryBackendError, type MemoryBackend, type MemoryHit } from "./backend/types.js";
import { findEntry, type EntryRow } from "./entries.js";
import { personalSign } from "./personal-patterns.js";
import { namespaceOf } from "./stores.js";
import { raiseSuggestion } from "./suggestions.js";
import type { StoreId } from "./types.js";

const PERSONAL_BATCH = 100;
const DUPLICATE_BATCH = 20;
/** After a pass that found nothing left to do, how long before the entries are read again. */
const IDLE_MS = 10_000;
/**
 * How near to the deposit's score against its own text another entry's must be for the two to say the same. A backend's
 * score has no fixed scale: mem0 adds a keyword score to the likeness and divides, so the same text can read 0.5 in one
 * store and 1 in another. Within one search the scale is one.
 */
export const NEAR_SHARE = 0.95;
const NEAREST = 6;
const MAX_TERMS = 8;

type Check = "personal_version" | "duplicate_version";

/** Live entries this check has not looked at as they are now. */
function due(db: Database, check: Check, where: string, limit: number): EntryRow[] {
  return db.prepare(
    `SELECT e.* FROM memory_entries AS e LEFT JOIN memory_checks AS c ON c.entry_id = e.id
      WHERE e.archived_at IS NULL ${where} AND c.${check} IS NOT e.version LIMIT ?`,
  ).all(limit) as EntryRow[];
}

function looked(db: Database, check: Check, row: EntryRow): void {
  db.prepare(
    `INSERT INTO memory_checks (entry_id, ${check}) VALUES (?, ?) ON CONFLICT(entry_id) DO UPDATE SET ${check} = excluded.${check}`,
  ).run(row.id, row.version);
}

/** Flag what looks personal among the shared stores' entries. Answers how many it looked at. */
export function checkPersonal(db: Database, now: Date, limit = PERSONAL_BATCH): number {
  return db.transaction(() => {
    const rows = due(db, "personal_version", "", limit);
    const shared = new Map<StoreId, boolean>();
    for (const row of rows) {
      if (!shared.has(row.store)) shared.set(row.store, !isPrivateStore(db, row.store));
      const sign = shared.get(row.store) ? personalSign(row.text) : null;
      if (sign) raiseSuggestion(db, { entry: row, kind: "personal", target: null, source: "check", note: sign }, now);
      looked(db, "personal_version", row);
    }
    return rows.length;
  }).immediate();
}

const wordsIn = (text: string): string[] => text.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);

/** An older live entry of the same store with the same words in the same order. */
function exactMatch(db: Database, row: EntryRow): EntryRow | undefined {
  const words = wordsIn(row.text);
  if (words.length === 0) return undefined;
  const said = words.join(" ");
  const terms = [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, MAX_TERMS);
  const older = db.prepare(
    `SELECT * FROM memory_entries WHERE rowid IN (SELECT rowid FROM memory_entries_fts WHERE memory_entries_fts MATCH ?)
       AND store = ? AND archived_at IS NULL AND (created_at, id) < (?, ?) ORDER BY created_at, id`,
  ).iterate(terms.map((term) => `"${term}"`).join(" AND "), row.store, row.created_at, row.id) as IterableIterator<EntryRow>;
  for (const other of older) if (wordsIn(other.text).join(" ") === said) return other;
  return undefined;
}

const isOlder = (other: EntryRow, row: EntryRow): boolean =>
  other.created_at < row.created_at || (other.created_at === row.created_at && other.id < row.id);

/**
 * The nearest older entry the backend puts close enough. The row decides which store a hit is in. None when the backend
 * did not answer with the deposit's own copy, since there is then nothing to measure against.
 */
function nearMatch(db: Database, row: EntryRow, hits: readonly MemoryHit[]): EntryRow | undefined {
  const byRef = db.prepare("SELECT * FROM memory_entries WHERE index_ref = ?");
  const own = hits.find((hit) => hit.ref === row.index_ref);
  if (!own || own.score <= 0) return undefined;
  for (const hit of hits.filter((found) => found.score >= own.score * NEAR_SHARE).sort((a, b) => b.score - a.score)) {
    const other = byRef.get(hit.ref) as EntryRow | undefined;
    if (other && other.id !== row.id && other.store === row.store && other.archived_at === null && isOlder(other, row)) return other;
  }
  return undefined;
}

/** Record what was found, unless the deposit has changed since it was read. */
function settle(db: Database, read: EntryRow, find: (row: EntryRow) => { other: EntryRow; note: string } | null, now: Date): void {
  db.transaction(() => {
    const row = findEntry(db, read.id);
    if (!row || row.version !== read.version) return;
    const found = find(row);
    if (found) raiseSuggestion(db, { entry: row, kind: "duplicate", target: found.other.id, source: "check", note: found.note }, now);
    looked(db, "duplicate_version", row);
  }).immediate();
}

const same = (other: EntryRow | undefined) => (other ? { other, note: "Says the same as an older entry." } : null);
const nearly = (other: EntryRow | undefined) => (other ? { other, note: "Says nearly the same as an older entry." } : null);

export interface Checking {
  db: Database;
  /** The backend while it may be sent anything, else null: only exact copies are found then. */
  backend: MemoryBackend | null;
  now: () => Date;
}

/** Answers false when the deposit has to wait for the backend. */
async function checkDeposit({ db, backend, now }: Checking, row: EntryRow): Promise<boolean> {
  if (exactMatch(db, row)) {
    settle(db, row, (current) => same(exactMatch(db, current)), now());
    return true;
  }
  const namespace = namespaceOf(db, row.store);
  // Its own copy is what the others are measured against, so it waits to be indexed.
  if (!backend || namespace === null || row.index_state !== "indexed") return false;
  const hits = await backend.search(namespace, row.text, NEAREST);
  settle(db, row, (current) => nearly(nearMatch(db, current, hits)), now());
  return true;
}

/** Look for what each deposit repeats. Answers how many were settled. */
export async function checkDuplicates(checking: Checking, limit = DUPLICATE_BATCH): Promise<number> {
  let settled = 0;
  for (const row of due(checking.db, "duplicate_version", "AND e.deposited = 1", limit)) {
    try {
      if (await checkDeposit(checking, row)) settled += 1;
    } catch (error) {
      // The message of another error could quote what was sent.
      const why = error instanceof MemoryBackendError ? error.message : "the backend could not be searched";
      logger.warn(`memory: the duplicate check stopped: ${why}`);
      break;
    }
  }
  return settled;
}

export interface CheckerDeps {
  backend: () => MemoryBackend | null;
  now: () => Date;
}

/** Runs both checks a batch at a time, one pass at once, and rests once there is nothing left. */
export class Checker {
  private running: Promise<void> | null = null;
  private restUntil = 0;
  private stopped = false;

  constructor(private readonly deps: CheckerDeps) {}

  pump(): void {
    if (this.stopped || this.running || this.deps.now().getTime() < this.restUntil) return;
    this.running = this.pass()
      .catch((error: unknown) => {
        this.restUntil = this.deps.now().getTime() + IDLE_MS;
        logger.warn(`memory: a check failed: ${error instanceof Error ? error.name : "unknown error"}`);
      })
      .finally(() => { this.running = null; });
  }

  /** Resolves when no pass is in progress. */
  async settle(): Promise<void> {
    await this.running;
  }

  stop(): Promise<void> {
    this.stopped = true;
    return this.settle();
  }

  private async pass(): Promise<void> {
    const db = initDb();
    const flagged = checkPersonal(db, this.deps.now());
    const compared = await checkDuplicates({ db, backend: this.deps.backend(), now: this.deps.now });
    if (flagged < PERSONAL_BATCH && compared < DUPLICATE_BATCH) this.restUntil = this.deps.now().getTime() + IDLE_MS;
  }
}
