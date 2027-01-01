/**
 * Who is asking memory, and what they may use (contracts/memory-api.md, "Who may call"; plan M7, M15). Every question
 * about access is answered here or in `scope.ts`, so that no caller of memory works one out for itself. Whether someone
 * may read a private board's store is spec 013's membership answer (`Visibility.canReadBoard`), here as everywhere.
 */
import type { Database } from "better-sqlite3";
import { getGrant, type BoardRole } from "../accounts/board-members.js";
import { getUserById } from "../accounts/users.js";
import { accountStandsForOperator, isActiveOwner, operatorMode } from "../calendar/operator-mode.js";
import { ownsBoard } from "../calendar/privacy/board-move.js";
import { chatClosed } from "../calendar/privacy/chat-access.js";
import { sessionStanding } from "../calendar/privacy/personal-employees.js";
import { privateBoards, Visibility, type PrivateBoard } from "../calendar/privacy/readable.js";
import { requesterOf } from "../calendar/privacy/requesters.js";
import { NO_ACCOUNT_PERSON, slotsOfPerson } from "../calendar/privacy/request-person.js";
import { authSessionUserId, verifiedAuthDeviceId } from "../gateway/auth.js";
import { CALLER_SESSION_HEADER, TOOL_CALL_HEADER, verifySessionCapability } from "../mcp/identity.js";
import { resolveCallerIdentity } from "../gateway/session-comm-guards.js";
import { getSession } from "../sessions/registry.js";
import type { Session } from "../shared/types.js";
import { memberIdentity, memberIdOf } from "../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { departmentOfStore, storeName } from "./store-names.js";
import { COMPANY_STORE, type StoreId } from "./types.js";

/** The private board whose store this is. Asked on each request, so that a board made private counts at once. */
export function privateBoardOfStore(db: Database, store: StoreId): PrivateBoard | undefined {
  const department = departmentOfStore(store);
  return department === null ? undefined : privateBoards(db).get(department);
}

export const isPrivateStore = (db: Database, store: StoreId): boolean => privateBoardOfStore(db, store) !== undefined;

/**
 * A store's name as the page is answered it. A personal board's slug is whatever was free ("personal-2"), and to its one
 * person it is "Personal", as their board is (lib/department-name.ts in the web app).
 */
export const shownStoreName = (db: Database, store: StoreId): string => (privateBoardOfStore(db, store)?.personalOwner ? "Personal" : storeName(store));

/**
 * The person a session acts for, into whose personal store it may deposit (FR-012): its person for a person's own agent,
 * else spec 013's requester, while their account is on. None for work nobody asked for, and none for a session with a chat
 * behind it that is not the operator's own.
 */
export function depositPerson(db: Database, session: Session): string | undefined {
  const standing = sessionStanding(db, session.id, session.employee);
  if (standing.kind === "stray" || chatClosed(db, session.id)) return undefined;
  const person = standing.kind === "personal" ? standing.person : requesterOf(db, session.id)?.person;
  if (person === undefined) return undefined;
  return accountIsOn(db, person) ? person : undefined;
}

/**
 * What a person is called. The operator has a name once an account is confirmed as theirs. A personal board outlives its
 * owner's account, so an account that is gone has no name, and is nobody else's.
 */
export function personName(db: Database, person: string): string {
  const mode = person === OPERATOR_ASSIGNEE ? operatorMode(db) : null;
  const userId = mode ? (mode.closed ? mode.account : null) : memberIdOf(person);
  return (userId ? getUserById(db, userId)?.displayName : undefined) ?? (mode ? "the operator" : "a former user");
}

/**
 * The person a session is offered a deposit for: none once it is marked, when it writes to its private store or nowhere,
 * and none without memory.
 */
export function offeredDeposit(db: Database, session: Session, rules: { marked: boolean; noMemory: string | null }): string | undefined {
  return rules.marked || rules.noMemory !== null ? undefined : depositPerson(db, session);
}

/**
 * Whether a store is the personal store of somebody whose account is disabled or gone. Nothing new goes into it, whoever
 * asks (spec, "Edge Cases"). Who may read it is still the board's membership answer alone.
 */
export function isOwnerOff(db: Database, store: StoreId): boolean {
  const owner = privateBoardOfStore(db, store)?.personalOwner;
  return !!owner && !accountIsOn(db, owner);
}

/** The operator has no account until one is confirmed as theirs, which then stands for them. */
function accountIsOn(db: Database, person: string): boolean {
  if (person !== OPERATOR_ASSIGNEE) {
    const userId = memberIdOf(person);
    return userId !== undefined && getUserById(db, userId)?.status === "active";
  }
  const mode = operatorMode(db);
  return !mode.closed || (mode.account !== null && getUserById(db, mode.account)?.status === "active");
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
  const board = privateBoardOfStore(db, store);
  if (board) return privateStoreRole(db, userId, board);
  if (userId === undefined || isActiveOwner(db, userId)) return "operator";
  const department = departmentOfStore(store);
  if (department === null || getUserById(db, userId)?.status !== "active") return null;
  return getGrant(db, userId, department)?.role ?? null;
}

/** A private store never opens by the company's owner role (FR-040): only to the board's members, by what each is on it. */
function privateStoreRole(db: Database, userId: string | undefined, board: PrivateBoard): StoreRole | null {
  const slots = slotsOfPerson(db, userId === undefined ? NO_ACCOUNT_PERSON : { kind: "account", userId });
  if (!new Visibility(db, { kind: "person", slots }).canReadBoard(board.department)) return null;
  if (ownsBoard(db, slots, board)) return "owner";
  return userId === undefined ? null : getGrant(db, userId, board.department)?.role ?? null;
}

/**
 * The people who may read a store, by identity: each active account that may, and the operator when none of those stands
 * for them.
 */
export function storeReaders(db: Database, store: StoreId): string[] {
  const active = db.prepare("SELECT id FROM users WHERE status = 'active'").pluck().all() as string[];
  const reading = active.filter((userId) => personStoreRole(db, userId, store) !== null);
  const operator = personStoreRole(db, undefined, store) !== null && !reading.some((userId) => accountStandsForOperator(db, userId));
  return [...(operator ? [OPERATOR_ASSIGNEE] : []), ...reading.map(memberIdentity)];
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
 * Deleting for good is the operator's in the company store and open boards, and in a private store its board's owner's
 * (FR-047).
 */
export function entryCan(role: StoreRole | null, archived: boolean, privateStore = false): EntryCan {
  const writes = role !== null && role !== "viewer";
  return {
    edit: writes,
    move: writes,
    archive: writes && !archived,
    restore: writes && archived,
    pin: writes && !archived,
    delete: role === (privateStore ? "owner" : "operator") && archived,
  };
}

/** {@link entryCan} for a person and an entry of this store. */
export function personEntryCan(db: Database, userId: string | undefined, store: StoreId, archived: boolean): EntryCan {
  return entryCan(personStoreRole(db, userId, store), archived, isPrivateStore(db, store));
}
