/**
 * The background checks that raise suggestions (research R7, R8): entries of shared stores that look personal, and
 * deposits that say what an older entry of the same store says. `memory_checks` holds what is still due, so a check
 * picks up where it stopped, looks again at what has changed, and reads nothing when there is nothing to do. Nothing here runs in a request:
 * a depositor is answered before anything is compared, and learns nothing of it. An entry's text goes to the memory
 * backend and nowhere else (FR-045), and a check writes no Activity and announces nothing.
 */
import type { Database } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { isPrivateStore } from "./access.js";
import { MemoryBackendError, type MemoryBackend, type MemoryHit } from "./backend/types.js";
import { findEntry, type EntryRow } from "./entries.js";
import { FIRST_BACKOFF_MS, MAX_BACKOFF_MS } from "./indexer.js";
import { personalSign } from "./personal-patterns.js";
import { namespaceOf, storesInUse } from "./stores.js";
import { raiseSuggestion } from "./suggestions.js";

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

/** Flag what looks personal among the shared stores' entries. Answers how many it looked at. */
export function checkPersonal(db: Database, now: Date, limit = PERSONAL_BATCH): number {
  return db.transaction(() => {
    const due = db.prepare("SELECT entry_id FROM memory_checks WHERE personal_due = 1 AND store = ? LIMIT ?").pluck();
    const done = db.prepare("UPDATE memory_checks SET personal_due = 0 WHERE entry_id = ?");
    let looked = 0;
    // A private store's entries are left due, and are not read here at all.
    for (const store of storesInUse(db).filter((used) => !isPrivateStore(db, used))) {
      if (looked >= limit) break;
      for (const id of due.all(store, limit - looked) as string[]) {
        const row = findEntry(db, id);
        const sign = row ? personalSign(row.text) : null;
        if (sign) raiseSuggestion(db, { entry: row!, kind: "personal", target: null, source: "check", note: sign }, now);
        done.run(id);
        looked += 1;
      }
    }
    return looked;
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

/** Whether an entry of the store written before this one is still on its way into the index. */
function olderPending(db: Database, row: EntryRow): boolean {
  return db.prepare(
    `SELECT 1 FROM memory_entries INDEXED BY idx_memory_entries_pending
      WHERE store = ? AND index_state = 'pending' AND (created_at, id) < (?, ?) LIMIT 1`,
  ).get(row.store, row.created_at, row.id) !== undefined;
}

interface Finding {
  other: EntryRow;
  note: string;
}

const same = (other: EntryRow | undefined): Finding | undefined =>
  (other ? { other, note: "Says the same as an older entry." } : undefined);

/**
 * The nearest older entry the backend puts close enough, or null for none. The row decides which store a hit is in.
 * Undefined while it cannot be told: the backend did not answer with the deposit's own copy, so there is nothing to
 * measure against, or nothing was found and an older entry is not indexed yet.
 */
function nearMatch(db: Database, row: EntryRow, hits: readonly MemoryHit[]): Finding | null | undefined {
  const byRef = db.prepare("SELECT * FROM memory_entries WHERE index_ref = ?");
  const own = hits.find((hit) => hit.ref === row.index_ref);
  if (!own || own.score <= 0) return undefined;
  for (const hit of hits.filter((found) => found.score >= own.score * NEAR_SHARE).sort((a, b) => b.score - a.score)) {
    const other = byRef.get(hit.ref) as EntryRow | undefined;
    if (other && other.id !== row.id && other.store === row.store && other.archived_at === null && isOlder(other, row)) {
      return { other, note: "Says nearly the same as an older entry." };
    }
  }
  return olderPending(db, row) ? undefined : null;
}

/**
 * Record what was found, and that the deposit has been compared. False, recording nothing, when it cannot be told yet or
 * the deposit has changed since it was read, which made it due again.
 */
function settle(db: Database, read: EntryRow, find: (row: EntryRow) => Finding | null | undefined, now: Date): boolean {
  return db.transaction(() => {
    const row = findEntry(db, read.id);
    if (!row || row.version !== read.version) return false;
    const found = find(row);
    if (found === undefined) return false;
    if (found) raiseSuggestion(db, { entry: row, kind: "duplicate", target: found.other.id, source: "check", note: found.note }, now);
    db.prepare("UPDATE memory_checks SET duplicate_due = 0 WHERE entry_id = ?").run(row.id);
    return true;
  }).immediate();
}

export interface Checking {
  db: Database;
  /** The backend while it may be sent anything, else null: only exact copies are found then. */
  backend: MemoryBackend | null;
  now: () => Date;
  /** Told why, when a search failed. */
  failed?: (why: string) => void;
}

/** Answers false when the deposit has to wait. */
async function checkDeposit({ db, backend, now }: Checking, row: EntryRow): Promise<boolean> {
  if (exactMatch(db, row)) return settle(db, row, (current) => same(exactMatch(db, current)), now());
  const namespace = namespaceOf(db, row.store);
  // Its own copy is what the others are measured against, so it waits to be indexed.
  if (!backend || namespace === null || row.index_state !== "indexed") return false;
  const hits = await backend.search(namespace, row.text, NEAREST);
  return settle(db, row, (current) => nearMatch(db, current, hits), now());
}

/**
 * Try a deposit that could not be compared again later, and later still each time, as the indexer does. One that changed
 * while it was being compared is due at once, and waits for nothing.
 */
function waits(db: Database, read: EntryRow, now: Date): void {
  const waited = db.prepare(
    `SELECT c.duplicate_waits FROM memory_checks AS c JOIN memory_entries AS e ON e.id = c.entry_id
      WHERE c.entry_id = ? AND e.version = ?`,
  ).pluck().get(read.id, read.version) as number | undefined;
  if (waited === undefined) return;
  const wait = Math.min(FIRST_BACKOFF_MS * 2 ** waited, MAX_BACKOFF_MS);
  db.prepare("UPDATE memory_checks SET duplicate_waits = ?, duplicate_at = ? WHERE entry_id = ?")
    .run(waited + 1, now.getTime() + wait, read.id);
}

/** Due now. One set further off than the longest wait is due too: the clock has been put back. */
const READY = "duplicate_due = 1 AND (duplicate_at <= @now OR duplicate_at > @farthest)";

const readyAt = (now: Date) => ({ now: now.getTime(), farthest: now.getTime() + MAX_BACKOFF_MS });

/**
 * Look for what each deposit that is ready repeats, those never tried first. One that cannot be compared holds up no
 * other: a text the backend refuses is passed over, and after any other failure the rest of the batch is compared by its
 * words alone. Answers how many were settled.
 */
export async function checkDuplicates(checking: Checking, limit = DUPLICATE_BATCH): Promise<number> {
  const { db, now } = checking;
  const due = db.prepare(
    `SELECT e.* FROM memory_checks AS c CROSS JOIN memory_entries AS e ON e.id = c.entry_id
      WHERE ${READY} ORDER BY c.duplicate_at LIMIT @limit`,
  ).all({ ...readyAt(now()), limit }) as EntryRow[];
  let { backend } = checking;
  let failure: string | null = null;
  let settled = 0;
  for (const row of due) {
    let done = false;
    try {
      done = await checkDeposit({ ...checking, backend }, row);
    } catch (error) {
      // The message of another error could quote what was sent.
      failure = error instanceof MemoryBackendError ? error.message : "the backend could not be searched";
      if (!(error instanceof MemoryBackendError && error.kind === "refused")) backend = null;
    }
    if (done) settled += 1;
    else waits(db, row, now());
  }
  if (failure !== null) checking.failed?.(failure);
  return settled;
}

const moreReady = (db: Database, now: Date): boolean =>
  db.prepare(`SELECT 1 FROM memory_checks WHERE ${READY} LIMIT 1`).get(readyAt(now)) !== undefined;

export interface CheckerDeps {
  backend: () => MemoryBackend | null;
  now: () => Date;
}

/** Runs both checks a batch at a time, one pass at once, and rests once there is nothing left. */
export class Checker {
  private running: Promise<void> | null = null;
  private restUntil = 0;
  private stopped = false;
  /** The last failure logged: the same one again is not news. */
  private warned: string | null = null;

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
    const failed = (why: string): void => {
      if (why !== this.warned) logger.warn(`memory: the duplicate check could not compare every deposit: ${why}`);
      this.warned = why;
    };
    await checkDuplicates({ db, backend: this.deps.backend(), now: this.deps.now, failed });
    if (flagged < PERSONAL_BATCH && !moreReady(db, this.deps.now())) this.restUntil = this.deps.now().getTime() + IDLE_MS;
  }
}
