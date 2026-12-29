/** A memory service over the test home's database, with an injected clock and the in-memory backend. */
import type { Database } from "better-sqlite3";
import { initDb } from "../../shared/db.js";
import { createMemoryService, type MemoryService } from "../service.js";
import { ensureStore, namespaceOf } from "../stores.js";
import { InMemoryBackend } from "../test-support/in-memory-backend.js";
import { boardStore, COMPANY_STORE, type Actor, type StoreId } from "../types.js";

export const DAY = 86_400_000;
const START = Date.parse("2027-01-01T00:00:00.000Z");

export const at = (milliseconds: number): Date => new Date(START + milliseconds);

export const support: StoreId = boardStore("support");
export const platform: StoreId = boardStore("platform");
export const stores: StoreId[] = [COMPANY_STORE, support];

export const person: Actor = { kind: "person", id: "person-1" };
export const agent: Actor = { kind: "employee", id: "support-agent", sessionId: "session-1" };

export interface Job {
  id: number;
  entry_id: string | null;
  op: "put" | "delete";
  ref: string | null;
  namespace: string | null;
}

export interface Harness {
  db: Database;
  service: MemoryService;
  backend: InMemoryBackend;
  clock: { now(): Date; advance(milliseconds: number): void };
  /** Run the queued jobs as the indexer would in the simplest case, so that entries can be found by the index. */
  index(): Promise<void>;
  jobs(): Job[];
  /** The backend namespace a store was given. */
  namespace(store: StoreId): string;
  activity(entryId?: string): Array<Record<string, unknown>>;
}

async function runJob(db: Database, backend: InMemoryBackend, job: Job): Promise<void> {
  if (job.op === "delete") return backend.remove(job.ref!);
  const row = db.prepare("SELECT store, text, archived_at, index_ref FROM memory_entries WHERE id = ?").get(job.entry_id) as
    | { store: string; text: string; archived_at: string | null; index_ref: string | null }
    | undefined;
  if (!row || row.archived_at !== null) return;
  ensureStore(db, row.store, new Date());
  const ref = row.index_ref ?? await backend.put(namespaceOf(db, row.store)!, job.entry_id!, row.text);
  if (row.index_ref !== null) await backend.replace(ref, row.text);
  db.prepare("UPDATE memory_entries SET index_ref = ?, index_state = 'indexed' WHERE id = ?").run(ref, job.entry_id);
}

export async function setup(): Promise<Harness> {
  const db = initDb();
  for (const table of ["memory_stores", "memory_entries", "memory_index_jobs", "memory_activity"]) db.exec(`DELETE FROM ${table}`);
  const backend = new InMemoryBackend();
  let time = START;
  const clock = { now: () => new Date(time), advance: (milliseconds: number) => { time += milliseconds; } };
  const jobs = () => db.prepare("SELECT id, entry_id, op, ref, namespace FROM memory_index_jobs ORDER BY id").all() as Job[];
  return {
    db,
    backend,
    clock,
    jobs,
    namespace: (store) => namespaceOf(db, store)!,
    service: createMemoryService({ backend: () => (backend.state === "ok" ? backend : null), now: clock.now }),
    async index() {
      for (const job of jobs()) {
        await runJob(db, backend, job);
        db.prepare("DELETE FROM memory_index_jobs WHERE id = ?").run(job.id);
      }
    },
    activity: (entryId) => db.prepare("SELECT * FROM memory_activity WHERE ? IS NULL OR entry_id = ? ORDER BY id")
      .all(entryId ?? null, entryId ?? null) as Array<Record<string, unknown>>,
  };
}
