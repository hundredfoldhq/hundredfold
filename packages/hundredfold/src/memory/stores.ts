import crypto from "node:crypto";
import type { Database } from "better-sqlite3";
import { isDepartmentArchived } from "../work-items/department-archive.js";
import { isOwnerOff } from "./access.js";
import { MemoryError, type StoreId } from "./types.js";

/** Random, so that two instances using one backend server never share a namespace, and so that nobody can guess a private
 *  store's from what `adopt` says is in use. */
const defaultNamespace = (store: StoreId): string => `hundredfold:${crypto.randomBytes(16).toString("hex")}:${store}`;

/** The backend's separation key of a store, or null for a store never used. */
export function namespaceOf(db: Database, store: StoreId): string | null {
  return (db.prepare("SELECT namespace FROM memory_stores WHERE id = ?").pluck().get(store) as string | undefined) ?? null;
}

/** Every store that has been used. */
export function storesInUse(db: Database): StoreId[] {
  return db.prepare("SELECT id FROM memory_stores ORDER BY id").pluck().all() as StoreId[];
}

/** A store comes into being on first use, and keeps the namespace it was made with. */
export function ensureStore(db: Database, store: StoreId, now: Date): void {
  db.prepare("INSERT INTO memory_stores (id, namespace, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING")
    .run(store, defaultNamespace(store), now.toISOString());
}

const BOARD_PREFIX = "board:";

/**
 * Refuse to put a new entry into an archived department's store, or into the personal store of somebody whose account is
 * off, whoever asks: a write, a move in, or an adoption. What the store already holds stays editable.
 */
export function assertStoreTakesNew(db: Database, store: StoreId): void {
  if (store.startsWith(BOARD_PREFIX) && isDepartmentArchived(db, store.slice(BOARD_PREFIX.length))) {
    throw new MemoryError("store_closed", "That department is archived, so its store takes no new entries.");
  }
  if (isOwnerOff(db, store)) throw new MemoryError("store_closed", "That store takes no new entries.");
}
