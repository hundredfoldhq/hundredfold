/**
 * Who is asking memory, and what they may use (contracts/memory-api.md, "Who may call"; plan M7, M14). Every question
 * about access is answered here or in `scope.ts`, so that no caller of memory works one out for itself.
 */
import type { Database } from "better-sqlite3";
import { getGrant, type BoardRole } from "../accounts/board-members.js";
import { getUserById } from "../accounts/users.js";
import { isActiveOwner } from "../calendar/operator-mode.js";
import { privateBoards } from "../calendar/privacy/readable.js";
import { authSessionUserId, verifiedAuthDeviceId } from "../gateway/auth.js";
import { CALLER_SESSION_HEADER, TOOL_CALL_HEADER, verifySessionCapability } from "../mcp/identity.js";
import { resolveCallerIdentity } from "../gateway/session-comm-guards.js";
import { getSession } from "../sessions/registry.js";
import type { Session } from "../shared/types.js";
import { departmentOfStore } from "./store-names.js";
import { COMPANY_STORE, type StoreId } from "./types.js";

/**
 * Until private stores are built, a private board's store is closed to everyone, its members and the operator included,
 * by name and by id (plan M14). Asked on each request, so that a board made private closes at once.
 */
export function isStoreClosed(db: Database, store: StoreId): boolean {
  const department = departmentOfStore(store);
  return department !== null && privateBoards(db).has(department);
}

export type MemoryCaller =
  | { kind: "session"; session: Session }
  /** A signed-in browser or app. `userId` is its account, and is undefined for a paired device that has none. */
  | { kind: "person"; userId: string | undefined };

type Headers = Record<string, string | string[] | undefined>;

function sessionCaller(headers: Headers): MemoryCaller | null {
  const identity = resolveCallerIdentity(headers, {
    sessionExists: (id) => !!getSession(id), verifySessionCapability, requireCapability: true,
  });
  if (identity.kind !== "session") return null;
  return { kind: "session", session: getSession(identity.callerId)! };
}

/**
 * The session or person behind a request, or null when neither is known. The gateway's bearer token says nothing here:
 * every session's shell holds it (FR-019). A request that claims to be a session is judged as one and nothing else, and
 * a person is known only by a sign-in that verifies. A device whose account is no longer an active owner is nobody:
 * board members have routes of their own.
 */
export function memoryCaller(db: Database, headers: Headers, home: string): MemoryCaller | null {
  if (headers[CALLER_SESSION_HEADER] !== undefined || headers[TOOL_CALL_HEADER] !== undefined) return sessionCaller(headers);
  const device = verifiedAuthDeviceId(headers, home);
  if (!device) return null;
  const userId = authSessionUserId(home, device);
  if (userId !== undefined && !isActiveOwner(db, userId)) return null;
  return { kind: "person", userId };
}

/** What a person is to one store. */
export type StoreRole = "operator" | BoardRole;

/**
 * A person's role on a store, or null when they may not read it (FR-040, FR-041). An owner, and a paired device with no
 * account, have the company's view. A board member reads the stores of their boards and not the company's.
 */
export function personStoreRole(db: Database, userId: string | undefined, store: StoreId): StoreRole | null {
  if (isStoreClosed(db, store)) return null;
  if (userId === undefined || isActiveOwner(db, userId)) return "operator";
  const department = departmentOfStore(store);
  if (department === null || getUserById(db, userId)?.status !== "active") return null;
  return getGrant(db, userId, department)?.role ?? null;
}

/** Every store in use that the person may read, the company's included when it is theirs. */
export function personStores(db: Database, userId: string | undefined): StoreId[] {
  const inUse = db.prepare("SELECT id FROM memory_stores WHERE id <> ? ORDER BY id").pluck().all(COMPANY_STORE) as string[];
  return [COMPANY_STORE, ...inUse].filter((store) => personStoreRole(db, userId, store) !== null);
}

export interface EntryCan {
  edit: boolean;
  move: boolean;
  archive: boolean;
  restore: boolean;
  pin: boolean;
  delete: boolean;
}

/**
 * What a person with this role may do to an entry. A move also needs a role that writes in the store it goes to.
 * Deleting for good is the operator's in the company store and open boards (FR-047); a private board's own owner gets it
 * with private stores.
 */
export function entryCan(role: StoreRole | null, archived: boolean): EntryCan {
  const writes = role !== null && role !== "viewer";
  return {
    edit: writes,
    move: writes,
    archive: writes && !archived,
    restore: writes && archived,
    pin: writes && !archived,
    delete: role === "operator" && archived,
  };
}
