/**
 * Live updates (contracts/memory-api.md, "Live updates"): `company:changed` with `entity: "memory"`, sent only to those
 * who may read the store as the frame goes out, and never with an entry's text.
 */
import type { IncomingHttpHeaders } from "node:http";
import type { Database } from "better-sqlite3";
import { logger } from "../shared/logger.js";
import { memoryCaller, personStoreRole } from "./access.js";
import type { StoreId } from "./types.js";

export type MemoryChangeAction = "created" | "updated" | "archived" | "restored" | "pinned" | "unpinned" | "moved" | "deleted";

export interface MemoryChange {
  entity: "memory";
  action: MemoryChangeAction;
  /** Null when many entries of the store changed at once. */
  id: string | null;
  store: StoreId;
}

let emitter: ((change: MemoryChange) => void) | null = null;

/** The gateway's broadcast. Without one, as in a command or a test of the service alone, nothing is announced. */
export function setMemoryEmitter(emit: ((change: MemoryChange) => void) | null): void {
  emitter = emit;
}

/** Say that an entry of this store changed, after the change is committed. It never fails the change. */
export function announce(action: MemoryChangeAction, id: string | null, store: StoreId): void {
  try {
    emitter?.({ entity: "memory", action, id, store });
  } catch (error) {
    logger.warn(`memory: a change could not be announced: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Say that many entries changed at once: one frame for each store, naming no entry. A frame apiece would ask about
 * every open socket thousands of times over.
 */
export function announceStores(action: MemoryChangeAction, stores: Iterable<StoreId>): void {
  for (const store of new Set(stores)) announce(action, null, store);
}

/** The memory change an event carries, rebuilt field by field, or undefined for any other event. */
export function readMemoryChange(event: string, payload: unknown): MemoryChange | undefined {
  if (event !== "company:changed" || !payload || typeof payload !== "object") return undefined;
  const { entity, action, id, store } = payload as Record<string, unknown>;
  if (entity !== "memory" || typeof action !== "string" || (id !== null && typeof id !== "string") || typeof store !== "string") return undefined;
  return { entity, action: action as MemoryChangeAction, id, store };
}

/** Whether the request behind an operator socket is, now, a person who may read the store. */
function mayHear(db: Database, headers: IncomingHttpHeaders, home: string, store: StoreId): boolean {
  const caller = memoryCaller(db, headers, home);
  return caller?.kind === "person" && personStoreRole(db, caller.userId, store) !== null;
}

/**
 * The text each operator socket is sent for a memory change, or null for a socket that gets nothing. Undefined for any
 * other event. A socket whose reader cannot be checked gets nothing. Members' sockets ask for themselves
 * (accounts/member-sockets.ts).
 */
export function memoryMessages(
  db: () => Database,
  home: string,
  event: string,
  payload: unknown,
): ((headers: IncomingHttpHeaders | undefined) => string | null) | undefined {
  const change = readMemoryChange(event, payload);
  if (!change) return undefined;
  const message = JSON.stringify({ event, payload: change, ts: Date.now() });
  return (headers) => {
    try {
      return headers && mayHear(db(), headers, home, change.store) ? message : null;
    } catch (error) {
      logger.warn(`Withholding a memory change from a socket: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };
}
