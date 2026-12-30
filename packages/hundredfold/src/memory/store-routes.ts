/** The routes about stores rather than one entry: scope, recall and write, deposits among them. */
import { operatorMode } from "../calendar/operator-mode.js";
import { recordMarks } from "../calendar/privacy/marks.js";
import { privateNotice } from "../calendar/privacy/notice.js";
import { getUserById } from "../accounts/users.js";
import { departmentSlugs } from "../gateway/known-departments.js";
import { existingPersonalBoard, ownerPersonalBoard } from "../gateway/private-boards.js";
import { json } from "../gateway/route-helpers.js";
import type { Session } from "../shared/types.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { depositPerson, isPrivateStore, personStoreRole } from "./access.js";
import { presentRecalled } from "./present.js";
import { provenanceViewer } from "./provenance.js";
import { checkedLimit } from "./recall.js";
import { badRequest, forbidden, notAllowed, privateMark, writeStoreName, type About, type Refused } from "./refusals.js";
import type { MemoryCall } from "./request.js";
import { sessionScope, type SessionScope } from "./scope.js";
import { checkText } from "./service.js";
import { departmentOfStore, namedStore, storeName, unbrokenName } from "./store-names.js";
import { namespaceOf } from "./stores.js";
import { boardStore, checkKind, type EntryKind, type StoreId } from "./types.js";

/** The word for the store of whoever the session acts for. */
const PERSONAL = "personal";

interface SessionCall {
  call: MemoryCall;
  session: Session;
  scope: SessionScope;
}

function sessionCall(call: MemoryCall, only: string): SessionCall {
  if (call.caller.kind !== "session" || !call.access.scope) throw notAllowed(only);
  return { call, session: call.caller.session, scope: call.access.scope };
}

export function optionalStore(input: Record<string, unknown>): string | undefined {
  if (input.store === undefined) return undefined;
  if (typeof input.store !== "string" || input.store.trim() === "") throw badRequest("store must be a store's name");
  return input.store;
}

const list = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(""));

/** The same words whether the store named exists or not. */
function sessionRefusal(scope: SessionScope, about: About): Refused {
  return forbidden("store_not_available",
    `That store is not available to this session. It writes to ${writeStoreName(scope, unbrokenName)} and recalls ${list(scope.recall.map(unbrokenName))}.`,
    about);
}

/** A company, a department's board, or a store already in use whose department has gone. */
function isStore({ db, presenting }: MemoryCall, store: StoreId): boolean {
  const department = departmentOfStore(store);
  return department === null || namespaceOf(db, store) !== null || departmentSlugs(presenting.config).includes(department);
}

/**
 * What a refusal over a named store says of it: the store when the caller may read it, and else nothing, so that one they
 * may not read and a made-up name leave the same line. A name is only a request's words.
 */
const aboutStore = (readable: boolean, name: string, store: StoreId | null): About =>
  (readable && store ? { target: name, store } : { unnamed: true });

/** Every store a session may read: by default, or by naming it. */
const sessionReads = (scope: SessionScope): StoreId[] => [...scope.recall, ...scope.mayName, ...scope.privates];

/** The store a session's request names, `personal` being that of whoever it acts for when they have one. */
function storeNamed({ call, session }: SessionCall, name: string): StoreId | null {
  if (name !== PERSONAL) return namedStore(name);
  const person = depositPerson(call.db, session);
  const board = person === undefined ? undefined : existingPersonalBoard(person);
  return board === undefined ? null : boardStore(board);
}

const aboutSessionStore = (asked: SessionCall, name: string): About => {
  const store = storeNamed(asked, name);
  return aboutStore(store !== null && sessionReads(asked.scope).includes(store), name, store);
};

/** A named store among `allowed`, or the refusal. */
function namedAmong(asked: SessionCall, name: string, allowed: readonly (StoreId | null)[]): StoreId {
  const store = storeNamed(asked, name);
  if (!store || !allowed.includes(store)) throw sessionRefusal(asked.scope, aboutSessionStore(asked, name));
  return store;
}

/**
 * The store a session suggests an entry for: any it may name, `personal` included. One it may not name is refused in the
 * same words as one there is none of.
 */
export function suggestedBySession(call: MemoryCall, name: string): StoreId {
  const asked = sessionCall(call, "Memory is not available to this session.");
  const { scope } = asked;
  const own = scope.writeHidden ? null : scope.writeStore;
  return namedAmong(asked, name, [...sessionReads(scope), own, storeNamed(asked, PERSONAL)]);
}

/** The store a person named, when it is one they may read, or for `write` one they may change. */
export function namedByPerson(call: MemoryCall, userId: string | undefined, name: string, needs: "read" | "write" = "write"): StoreId {
  const store = namedStore(name);
  const role = store && isStore(call, store) ? personStoreRole(call.db, userId, store) : null;
  if (!store || role === null || (needs === "write" && role === "viewer")) {
    throw forbidden("store_not_available", "That store is not available to you.", aboutStore(role !== null, name, store));
  }
  return store;
}

/** Where a write goes: the rule that chose the store (`named` when the request did), and whether it is a deposit. */
interface Target {
  store: StoreId;
  rule: string;
  deposit: boolean;
}

/**
 * A marked session writes to its write store and nowhere else (FR-015), and by deposit where it is not a member. While
 * it may not be told that store's name it names none: success would confirm a guess at it (FR-005b).
 */
function markedTarget(asked: SessionCall, name: string | undefined): Target {
  const { scope } = asked;
  const store = name === undefined ? scope.writeStore : storeNamed(asked, name);
  if (store === null || store !== scope.writeStore || (name !== undefined && scope.writeHidden)) {
    throw privateMark(scope, name === undefined ? {} : aboutSessionStore(asked, name));
  }
  return { store, rule: name === undefined ? "mark" : "named", deposit: !scope.privates.includes(store) };
}

/** The personal store of whoever the session acts for, their board made on the first deposit (FR-012). */
function personalTarget({ call, session, scope }: SessionCall): Target {
  const person = depositPerson(call.db, session);
  if (person === undefined) throw sessionRefusal(scope, { unnamed: true });
  return { store: boardStore(ownerPersonalBoard(call.host, person)), rule: "named", deposit: true };
}

/** A session with no mark: every write into a private store is a deposit (FR-014). */
function unmarkedTarget(asked: SessionCall, name: string | undefined): Target {
  const { call, scope } = asked;
  if (name === PERSONAL) return personalTarget(asked);
  const store = name === undefined ? scope.writeStore! : namedAmong(asked, name, [scope.writeStore, ...scope.mayName, ...scope.privates]);
  return { store, rule: name === undefined ? scope.rule : "named", deposit: isPrivateStore(call.db, store) };
}

function writeTarget(call: MemoryCall, name: string | undefined): Target {
  if (call.caller.kind === "person") {
    if (name === undefined) throw badRequest("store is required");
    return { store: namedByPerson(call, call.caller.userId, name), rule: "named", deposit: false };
  }
  const asked = sessionCall(call, "Memory is not available to this session.");
  return asked.scope.marked ? markedTarget(asked, name) : unmarkedTarget(asked, name);
}

export function writeEntry(call: MemoryCall): void {
  const { input } = call;
  const { text, kind } = input;
  checkText(text);
  if (kind !== undefined) checkKind(kind);
  const { store, rule, deposit } = writeTarget(call, optionalStore(input));
  const entry = call.service.write({ stores: [store], store, text, kind: kind as EntryKind | undefined, by: call.access.by, rule, deposit });
  // A deposit is told nothing of the store, not even which it went to (FR-013).
  if (deposit) json(call.res, { id: entry.id, stored: true }, 201);
  else json(call.res, { id: entry.id, stored: true, store, storeName: storeName(store), rule }, 201);
}

/**
 * What a session is answered with anything of a private store: the notice, once the session carries the board's mark
 * (FR-009, FR-010). Nothing for a person, or with no private store among these. It throws when the mark cannot be
 * written, so that nothing of the store is answered then.
 */
export function privateRead({ caller, db }: MemoryCall, stores: readonly StoreId[]): { privateNotice?: string } {
  if (caller.kind !== "session") return {};
  const boards = stores.filter((store) => isPrivateStore(db, store)).map((store) => departmentOfStore(store)!);
  if (boards.length === 0) return {};
  recordMarks(db, caller.session.id, boards);
  return { privateNotice: privateNotice(db, { boards }, caller.session.id) };
}

const SESSIONS_RECALL = "Recall is for sessions.";

function recallStores(call: MemoryCall, name: string | undefined): SessionCall & { stores: StoreId[] } {
  if (call.caller.kind === "person") {
    const store = name === undefined ? null : namedStore(name);
    const readable = store !== null && isStore(call, store) && personStoreRole(call.db, call.caller.userId, store) !== null;
    throw notAllowed(SESSIONS_RECALL, name === undefined ? {} : aboutStore(readable, name, store));
  }
  const asked = sessionCall(call, SESSIONS_RECALL);
  const stores = name === undefined ? asked.scope.recall : [namedAmong(asked, name, sessionReads(asked.scope))];
  return { ...asked, stores };
}

export async function recall(call: MemoryCall): Promise<void> {
  const { input } = call;
  const query = { query: input.query as string, kind: input.kind as EntryKind | undefined, limit: input.limit as number | undefined };
  checkedLimit(query);
  const name = optionalStore(input);
  const { session, scope, stores } = recallStores(call, name);
  const result = await call.service.recall({ ...query, stores, todoId: scope.todoId });
  // The index is awaited, so what the session may read is asked again before anything is answered.
  const now = sessionScope(call.db, session);
  const readable = !now ? [] : name === undefined ? now.recall : sessionReads(now);
  const entries = result.entries.filter((entry) => readable.includes(entry.store));
  const searched = result.stores.filter((store) => readable.includes(store));
  const notice = privateRead(call, searched);
  // Who may be told what is asked again too, now that the session may carry a mark it did not.
  const presenting = { ...call.presenting, viewer: provenanceViewer(call.db, call.caller) };
  json(call.res, {
    ...notice,
    entries: entries.map((entry) => presentRecalled(presenting, entry)),
    stores: searched,
    degraded: result.degraded,
  });
}

/** What the person a session deposits for is called. */
function personName(call: MemoryCall, person: string): string {
  const mode = operatorMode(call.db);
  const userId = memberIdOf(person) ?? (mode.closed ? mode.account : null);
  return (userId ? getUserById(call.db, userId)?.displayName : undefined) ?? "the operator";
}

/** The deposit a session is offered: none once it is marked, when it writes to its private store or nowhere. */
function depositOffer(call: MemoryCall, session: Session, rules: SessionScope): { store: string; for: string } | null {
  const person = rules.marked || rules.noMemory !== null ? undefined : depositPerson(call.db, session);
  return person === undefined ? null : { store: PERSONAL, for: personName(call, person) };
}

export function scope(call: MemoryCall): void {
  const { session, scope: rules } = sessionCall(call, "A session's scope is asked by that session.");
  const named = (store: StoreId) => ({ id: store, name: storeName(store) });
  const write = rules.writeStore === null ? null : rules.writeHidden ? { id: null, name: "a private store" } : named(rules.writeStore);
  json(call.res, {
    writeStore: write,
    rule: rules.rule,
    because: rules.because,
    recall: rules.recall.map(named),
    mayName: rules.mayName,
    private: rules.privates.map(named),
    deposit: depositOffer(call, session, rules),
    marked: rules.marked,
  });
}
