/** The routes about stores rather than one entry: scope, recall and write. */
import { departmentSlugs } from "../gateway/known-departments.js";
import { json } from "../gateway/route-helpers.js";
import { isStoreClosed, personStoreRole } from "./access.js";
import { presentRecalled } from "./present.js";
import { checkedLimit } from "./recall.js";
import { badRequest, forbidden, notAllowed, type About, type Refused } from "./refusals.js";
import type { MemoryCall } from "./request.js";
import { sessionScope, type SessionScope } from "./scope.js";
import { checkText } from "./service.js";
import { departmentOfStore, namedStore, storeName, unbrokenName } from "./store-names.js";
import { namespaceOf } from "./stores.js";
import { checkKind, type EntryKind, type StoreId } from "./types.js";

function sessionScopeOf(call: MemoryCall, only: string): SessionScope {
  if (!call.access.scope) throw notAllowed(only);
  return call.access.scope;
}

export function optionalStore(input: Record<string, unknown>): string | undefined {
  if (input.store === undefined) return undefined;
  if (typeof input.store !== "string" || input.store.trim() === "") throw badRequest("store must be a store's name");
  return input.store;
}

const list = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(""));

/** The same words whether the store named exists or not. */
function sessionRefusal(scope: SessionScope, about: About): Refused {
  const write = scope.writeStore ? unbrokenName(scope.writeStore) : "no store";
  return forbidden("store_not_available",
    `That store is not available to this session. It writes to ${write} and recalls ${list(scope.recall.map(unbrokenName))}.`, about);
}

/** A company, a department's board, or a store already in use whose department has gone. */
function isStore({ db, presenting }: MemoryCall, store: StoreId): boolean {
  const department = departmentOfStore(store);
  return department === null || namespaceOf(db, store) !== null || departmentSlugs(presenting.config).includes(department);
}

/**
 * What a refusal over a named store says of it: the store when there is such a one and it is open, and else nothing, so
 * that a closed store and a made-up name read alike. A name is only a request's words.
 */
const aboutStore = (call: MemoryCall, name: string, store: StoreId | null): About =>
  (store && isStore(call, store) && !isStoreClosed(call.db, store) ? { target: name, store } : { unnamed: true });

/** The store a session named, when it is one it may name: its own, and the others its rules give it. */
function namedBySession(call: MemoryCall, scope: SessionScope, name: string): StoreId {
  const store = namedStore(name);
  if (!store || ![scope.writeStore, ...scope.mayName].includes(store)) throw sessionRefusal(scope, aboutStore(call, name, store));
  return store;
}

/** The store a person named, when it is one they may read, or for `write` one they may change. */
export function namedByPerson(call: MemoryCall, userId: string | undefined, name: string, needs: "read" | "write" = "write"): StoreId {
  const store = namedStore(name);
  const role = store && isStore(call, store) ? personStoreRole(call.db, userId, store) : null;
  if (!store || role === null || (needs === "write" && role === "viewer")) {
    throw forbidden("store_not_available", "That store is not available to you.", aboutStore(call, name, store));
  }
  return store;
}

/** The store a write goes to, and the rule that chose it: `named` when the request chose another. */
function writeTarget(call: MemoryCall, name: string | undefined): { store: StoreId; rule: string } {
  if (call.caller.kind === "person") {
    if (name === undefined) throw badRequest("store is required");
    return { store: namedByPerson(call, call.caller.userId, name), rule: "named" };
  }
  const scope = sessionScopeOf(call, "Memory is not available to this session.");
  const store = name === undefined ? scope.writeStore! : namedBySession(call, scope, name);
  return { store, rule: name === undefined ? scope.rule : "named" };
}

export function writeEntry(call: MemoryCall): void {
  const { input } = call;
  const { text, kind } = input;
  checkText(text);
  if (kind !== undefined) checkKind(kind);
  const { store, rule } = writeTarget(call, optionalStore(input));
  const entry = call.service.write({ stores: [store], store, text, kind: kind as EntryKind | undefined, by: call.access.by, rule });
  json(call.res, { id: entry.id, stored: true, store, storeName: storeName(store), rule }, 201);
}

const SESSIONS_RECALL = "Recall is for sessions.";

export async function recall(call: MemoryCall): Promise<void> {
  const { input } = call;
  const asked = { query: input.query as string, kind: input.kind as EntryKind | undefined, limit: input.limit as number | undefined };
  checkedLimit(asked);
  const name = optionalStore(input);
  if (call.caller.kind === "person") throw notAllowed(SESSIONS_RECALL, name === undefined ? {} : aboutStore(call, name, namedStore(name)));
  const scope = sessionScopeOf(call, SESSIONS_RECALL);
  const stores = name === undefined ? scope.recall : [namedBySession(call, scope, name)];
  const result = await call.service.recall({ ...asked, stores, todoId: scope.todoId });
  // The index is awaited, so what the session may read is asked again before anything is answered.
  const readable = sessionScope(call.db, call.caller.session)?.recall ?? [];
  const entries = result.entries.filter((entry) => readable.includes(entry.store));
  json(call.res, {
    entries: entries.map((entry) => presentRecalled(call.presenting, entry)),
    stores: result.stores.filter((store) => readable.includes(store)),
    degraded: result.degraded,
  });
}

export function scope(call: MemoryCall): void {
  const rules = sessionScopeOf(call, "A session's scope is asked by that session.");
  const named = (store: StoreId) => ({ id: store, name: storeName(store) });
  json(call.res, {
    writeStore: rules.writeStore ? named(rules.writeStore) : null,
    rule: rules.rule,
    because: rules.because,
    recall: rules.recall.map(named),
    mayName: rules.mayName,
    private: [],
    deposit: null,
    marked: false,
  });
}
