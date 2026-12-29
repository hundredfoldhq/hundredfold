/**
 * Putting a store's entries into the backend again, as when the config names another server
 * (specs/017-memory-stores/contracts/backend.md, "A changed server").
 */
import crypto from "node:crypto";
import type { Database } from "better-sqlite3";
import { queuePut } from "./outbox.js";
import type { StoreId } from "./types.js";

/** What is kept of a backend's address. Never the address itself, which may carry a secret. */
export const serverKey = (url: string): string => crypto.createHash("sha256").update(url.replace(/\/+$/, "")).digest("hex");

/** The server a store's entries were last put on, or null for none yet. */
export function indexedOn(db: Database, store: StoreId): string | null {
  return (db.prepare("SELECT indexed_on FROM memory_stores WHERE id = ?").pluck().get(store) as string | null | undefined) ?? null;
}

/**
 * Queue every indexed entry of a store to be put again. Each keeps its ref: a server that still has it has the text
 * replaced under it, and one that does not is given a new copy.
 */
export function reindexStore(db: Database, store: StoreId, now: Date): void {
  db.transaction(() => {
    const ids = db.prepare("SELECT id FROM memory_entries WHERE store = ? AND archived_at IS NULL AND index_ref IS NOT NULL")
      .pluck().all(store) as string[];
    const pending = db.prepare("UPDATE memory_entries SET index_state = 'pending' WHERE id = ?");
    for (const id of ids) {
      pending.run(id);
      queuePut(db, id, now);
    }
  }).immediate();
}

/** Note the server a store is indexed on from now, and reindex it when that is another one. */
export function followServer(db: Database, store: StoreId, server: string, now: Date): void {
  db.transaction(() => {
    if (indexedOn(db, store) === server) return;
    db.prepare("UPDATE memory_stores SET indexed_on = ? WHERE id = ?").run(server, store);
    reindexStore(db, store, now);
  }).immediate();
}

/** As {@link followServer} for every store, each in its own transaction: a stop halfway leaves the rest to be done. */
export function followServerInAll(db: Database, server: string, now: Date): void {
  const stores = db.prepare("SELECT id FROM memory_stores WHERE indexed_on IS NOT ? ORDER BY id").pluck().all(server) as StoreId[];
  for (const store of stores) followServer(db, store, server, now);
}
