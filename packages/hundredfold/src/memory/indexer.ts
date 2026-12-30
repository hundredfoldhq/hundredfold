/**
 * Runs the outbox (specs/017-memory-stores/data-model.md, `memory_index_jobs` and "Order"): an entry's jobs oldest
 * first and one at a time, four entries at once, each failure backing off and holding back that entry's later jobs
 * only. A job is removed in the transaction that records what it did, so a stop or a crash at any point leaves either
 * the job or its result.
 */
import type { Database } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { MemoryBackendError, type MemoryBackend } from "./backend/types.js";
import { findEntry, type EntryRow } from "./entries.js";
import { insertPut, queueDelete } from "./outbox.js";
import { followServer, indexedOn } from "./reindex.js";
import { ensureStore, namespaceOf } from "./stores.js";

const CONCURRENCY = 4;
export const FIRST_BACKOFF_MS = 2_000;
export const MAX_BACKOFF_MS = 5 * 60 * 1000;

interface Job {
  id: number;
  entry_id: string | null;
  op: "put" | "delete";
  ref: string | null;
  attempts: number;
}

/** A row as a put found it: what is sent, and what must still hold when the result is recorded. */
interface Taken {
  text: string;
  version: number;
  store: string;
  namespace: string;
  ref: string | null;
  /** The server it is sent to. */
  server: string;
}

/**
 * The oldest job of each entry that is due and not in progress. A job more than the longest backoff away is due too:
 * the clock has gone back since it was set.
 */
const NEXT_JOB = `
SELECT id, entry_id, op, ref, attempts FROM memory_index_jobs AS job
 WHERE (next_at <= @now OR next_at > @farthest)
   AND (entry_id IS NULL OR id = (SELECT min(id) FROM memory_index_jobs AS older WHERE older.entry_id = job.entry_id))
   AND coalesce(entry_id, 'job:' || id) NOT IN (SELECT value FROM json_each(@busy))
 ORDER BY id LIMIT 1`;

const keyOf = (job: Job): string => job.entry_id ?? `job:${job.id}`;

/** What may be logged and kept of a failure. Another error's message could quote what was sent. */
const describe = (error: unknown): string =>
  error instanceof MemoryBackendError ? error.message : error instanceof Error ? error.name : "unknown error";

const finish = (db: Database, job: Job): void => {
  db.prepare("DELETE FROM memory_index_jobs WHERE id = ?").run(job.id);
};

/** A put for an entry that needs one and has none queued. */
function ensurePut(db: Database, entryId: string, now: Date): void {
  if (!db.prepare("SELECT 1 FROM memory_index_jobs WHERE entry_id = ? AND op = 'put'").get(entryId)) insertPut(db, entryId, now);
}

/**
 * Null when there is nothing to index: the row is gone, or archived and so to have no copy. The store is noted as
 * indexed on the server before anything is sent there.
 */
function take(db: Database, entryId: string, server: string, now: Date): Taken | null {
  const row = findEntry(db, entryId);
  if (!row || row.archived_at !== null) return null;
  ensureStore(db, row.store, now);
  followServer(db, row.store, server, now);
  const namespace = namespaceOf(db, row.store)!;
  return { text: row.text, version: row.version, store: row.store, namespace, ref: row.index_ref, server };
}

/** Replace the text under the row's ref, or add it where there is none to replace. */
async function send(backend: MemoryBackend, entryId: string, taken: Taken): Promise<string> {
  if (taken.ref !== null && (await backend.replace(taken.ref, taken.text))) return taken.ref;
  return backend.put(taken.namespace, entryId, taken.text);
}

/** Whether the copy just made is of an entry that has left where it was put: archived, moved or given a new namespace. */
const hasLeft = (db: Database, row: EntryRow, taken: Taken): boolean =>
  row.archived_at !== null || row.store !== taken.store || namespaceOf(db, row.store) !== taken.namespace;

/**
 * Record a put's result against the row as it is now. Call inside the transaction that has just finished its job:
 * a new put queued here must not collapse into it.
 */
function record(db: Database, entryId: string, sent: { taken: Taken; ref: string }, now: Date): void {
  const { taken, ref } = sent;
  const row = findEntry(db, entryId);
  const drop = (): void => queueDelete(db, { entryId, ref, namespace: taken.namespace }, now);
  if (!row) return drop();
  if (hasLeft(db, row, taken)) {
    drop();
    if (row.archived_at === null) ensurePut(db, entryId, now);
    return;
  }
  // A ref already queued for removal, as after an archive and a restore, is never the row's again.
  if (db.prepare("SELECT 1 FROM memory_index_jobs WHERE ref = ? AND op = 'delete'").get(ref)) return ensurePut(db, entryId, now);
  // Neither a later change of the row nor a change of server since it was sent leaves it indexed.
  const current = row.version === taken.version && indexedOn(db, row.store) === taken.server;
  db.prepare("UPDATE memory_entries SET index_ref = ?, index_state = ? WHERE id = ?").run(ref, current ? "indexed" : "pending", entryId);
  if (!current) ensurePut(db, entryId, now);
}

/** A backend and the key of the server it speaks to (`serverKey`). */
export interface ServedBackend {
  backend: MemoryBackend;
  server: string;
}

export interface IndexerDeps {
  /** The backend while its last check was `ok`, else null: no job is started then. */
  backend: () => ServedBackend | null;
  now: () => Date;
}

export class Indexer {
  private readonly busy = new Map<string, Promise<void>>();
  private stopped = false;

  constructor(private readonly deps: IndexerDeps) {}

  /** Start every job that may start now. Each one that ends looks for the next. */
  pump(): void {
    while (!this.stopped && this.busy.size < CONCURRENCY) {
      const served = this.deps.backend();
      const job = served && this.next();
      if (!served || !job) return;
      this.start(job, served);
    }
  }

  /** Every job waiting is due at once: the backend is back, so what failed without it has no reason to wait. */
  release(): void {
    initDb().prepare("UPDATE memory_index_jobs SET attempts = 0, next_at = ?").run(this.deps.now().toISOString());
  }

  /** Resolves when nothing is in progress. */
  async settle(): Promise<void> {
    while (this.busy.size > 0) await Promise.all(this.busy.values());
  }

  /** Start nothing more. What is in progress ends and records its result. */
  stop(): Promise<void> {
    this.stopped = true;
    return this.settle();
  }

  private next(): Job | undefined {
    const now = this.deps.now();
    return initDb().prepare(NEXT_JOB).get({
      now: now.toISOString(),
      farthest: new Date(now.getTime() + MAX_BACKOFF_MS).toISOString(),
      busy: JSON.stringify([...this.busy.keys()]),
    }) as Job | undefined;
  }

  private start(job: Job, served: ServedBackend): void {
    const key = keyOf(job);
    const running = this.run(job, served)
      .catch((error: unknown) => this.backOff(job, error))
      .then(() => {
        this.busy.delete(key);
        this.pump();
      })
      // The database could not be written: the job stands, and the next tick finds it.
      .catch((error: unknown) => {
        this.busy.delete(key);
        logger.warn(`memory: the indexer could not record a job: ${describe(error)}`);
      });
    this.busy.set(key, running);
  }

  /** Nothing is awaited before the row is taken, so what it notes of the server is what `backend` speaks to. */
  private async run(job: Job, { backend, server }: ServedBackend): Promise<void> {
    const db = initDb();
    if (job.op === "delete") {
      await backend.remove(job.ref!);
      return finish(db, job);
    }
    const entryId = job.entry_id!;
    const taken = db.transaction(() => take(db, entryId, server, this.deps.now())).immediate();
    if (!taken) return finish(db, job);
    const ref = await send(backend, entryId, taken);
    db.transaction(() => {
      finish(db, job);
      record(db, entryId, { taken, ref }, this.deps.now());
    }).immediate();
  }

  private backOff(job: Job, error: unknown): void {
    const attempts = job.attempts + 1;
    const wait = Math.min(FIRST_BACKOFF_MS * 2 ** (attempts - 1), MAX_BACKOFF_MS);
    const why = describe(error);
    initDb().prepare("UPDATE memory_index_jobs SET attempts = ?, next_at = ?, last_error = ? WHERE id = ?")
      .run(attempts, new Date(this.deps.now().getTime() + wait).toISOString(), why, job.id);
    logger.warn(`memory: a ${job.op} job failed and is retried in ${wait / 1000} s: ${why}`);
  }
}
