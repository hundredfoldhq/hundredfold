/** The routes about stores rather than one entry: scope, recall, write and status. */
import { departmentSlugs } from "../gateway/known-departments.js";
import { json } from "../gateway/route-helpers.js";
import { memoryOn } from "../shared/memory-config.js";
import { isStoreClosed, personStoreRole } from "./access.js";
import { presentRecalled } from "./present.js";
import { checkedLimit } from "./recall.js";
import { badRequest, forbidden, notAllowed, type Refused } from "./refusals.js";
import type { MemoryCall } from "./request.js";
import { memoryStatus } from "./runtime.js";
import { sessionScope, type SessionScope } from "./scope.js";
import { checkText } from "./service.js";
import { departmentOfStore, namedStore, storeName } from "./store-names.js";
import { namespaceOf } from "./stores.js";
import { checkKind, COMPANY_STORE, type EntryKind, type StoreId } from "./types.js";

function sessionScopeOf(call: MemoryCall, only: string): SessionScope {
  if (!call.access.scope) throw notAllowed(only);
  return call.access.scope;
}

function optionalStore(input: Record<string, unknown>): string | undefined {
  if (input.store === undefined) return undefined;
  if (typeof input.store !== "string" || input.store.trim() === "") throw badRequest("store must be a store's name");
  return input.store;
}

const list = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(""));

/** The same words whether the store named exists or not. */
function sessionRefusal(scope: SessionScope, target: string): Refused {
  const write = scope.writeStore ? storeName(scope.writeStore) : "no store";
  return forbidden("store_not_available",
    `That store is not available to this session. It writes to ${write} and recalls ${list(scope.recall.map(storeName))}.`, { target });
}

/** The store a session named, when it is one it may name: its own, and the others its rules give it. */
function namedBySession(scope: SessionScope, name: string): StoreId {
  const store = namedStore(name);
  if (!store || ![scope.writeStore, ...scope.mayName].includes(store)) throw sessionRefusal(scope, name);
  return store;
}

/** A company, a department's board, or a store already in use whose department has gone. */
function isStore({ db, presenting }: MemoryCall, store: StoreId): boolean {
  const department = departmentOfStore(store);
  return department === null || namespaceOf(db, store) !== null || departmentSlugs(presenting.config).includes(department);
}

/**
 * Where a person's refusal over a named store is filed: under it only when there is such a store and it is open. A
 * closed store's lines are shown to nobody, so filing there would tell its name apart from one that is no store; and a
 * name is only ever a request's words.
 */
const filedUnder = (call: MemoryCall, store: StoreId | null): StoreId =>
  (store && isStore(call, store) && !isStoreClosed(call.db, store) ? store : COMPANY_STORE);

/** The store a person named, when it is one they may read, or for `write` one they may change. */
export function namedByPerson(call: MemoryCall, userId: string | undefined, name: string, needs: "read" | "write" = "write"): StoreId {
  const store = namedStore(name);
  const role = store && isStore(call, store) ? personStoreRole(call.db, userId, store) : null;
  if (!store || role === null || (needs === "write" && role === "viewer")) {
    throw forbidden("store_not_available", "That store is not available to you.", { target: name, store: filedUnder(call, store) });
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
  const store = name === undefined ? scope.writeStore! : namedBySession(scope, name);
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
  if (call.caller.kind === "person") throw notAllowed(SESSIONS_RECALL, { target: name, store: name === undefined ? null : namedStore(name) });
  const scope = sessionScopeOf(call, SESSIONS_RECALL);
  const stores = name === undefined ? scope.recall : [namedBySession(scope, name)];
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

/** For whoever runs the company: a person, and never a session. */
export function status(call: MemoryCall): void {
  if (call.caller.kind !== "person") throw notAllowed("Memory status is for the operator.");
  const { config } = call.presenting;
  const { state, error, pendingJobs, oldestPendingAt } = memoryStatus();
  json(call.res, {
    enabled: memoryOn(config),
    backend: { type: config.memory?.backend?.type ?? "mem0", state, error },
    pendingJobs,
    oldestPendingAt,
  });
}
