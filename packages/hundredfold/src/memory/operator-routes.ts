/** The operator's routes: status, adopting a bank and reindexing (contracts/memory-api.md, "Operator"). */
import { json } from "../gateway/route-helpers.js";
import { memoryOn } from "../shared/memory-config.js";
import { isPrivateStore, personStores } from "./access.js";
import { MAX_BATCH } from "./adopt.js";
import { badRequest, forbidden, notAllowed, Refused } from "./refusals.js";
import { serverKey } from "./reindex.js";
import type { MemoryCall } from "./request.js";
import { memoryStatus } from "./runtime.js";
import { namedByPerson, optionalStore } from "./store-routes.js";
import { storesInUse } from "./stores.js";
import type { StoreId } from "./types.js";

/** A whole batch of entries at their longest, every character escaped. */
export const ADOPT_BODY_BYTES = MAX_BATCH * 32 * 1024 + 64 * 1024;

const MAX_NAMESPACE_LENGTH = 256;

/** For whoever runs the company: a person, and never a session. Answers the account, undefined for a paired device. */
export function operator(call: MemoryCall, only: string): string | undefined {
  if (call.caller.kind !== "person") throw notAllowed(only);
  return call.caller.userId;
}

export function status(call: MemoryCall): void {
  const userId = operator(call, "Memory status is for the operator.");
  const { config } = call.presenting;
  const { state, error, pendingJobs, oldestPendingAt } = memoryStatus(personStores(call.db, userId));
  json(call.res, {
    enabled: memoryOn(config),
    backend: { type: config.memory?.backend?.type ?? "mem0", state, error },
    pendingJobs,
    oldestPendingAt,
  });
}

/** A namespace is the backend's key for the bank, taken exactly as given. */
function namespaceIn(input: Record<string, unknown>): string {
  const { namespace } = input;
  const usable = typeof namespace === "string" && namespace !== "" && namespace.trim() === namespace
    && namespace.length <= MAX_NAMESPACE_LENGTH && !/\p{Cc}/u.test(namespace);
  if (!usable) throw badRequest(`namespace must be 1 to ${MAX_NAMESPACE_LENGTH} characters, with no space at either end`);
  return namespace;
}

export function adopt(call: MemoryCall): void {
  const userId = operator(call, "Adopting a memory bank is for the operator.");
  const { input } = call;
  const { dryRun, entries } = input;
  if (dryRun !== undefined && typeof dryRun !== "boolean") throw badRequest("dryRun must be true or false");
  if (!Array.isArray(entries) || entries.length > MAX_BATCH) throw badRequest(`entries must be a list of at most ${MAX_BATCH}`);
  const name = optionalStore(input);
  if (name === undefined) throw badRequest("store is required");
  const namespace = namespaceIn(input);
  const store = namedByPerson(call, userId, name);
  // A private store never takes a bank: its namespace and entry ids would be words somebody chose, and so guessable.
  if (isPrivateStore(call.db, store)) throw forbidden("store_not_available", "That store is not available to you.", { unnamed: true });
  const server = serverKey(call.presenting.config.memory!.backend!.url!);
  const suggestible = (suggested: string): StoreId | null => {
    try {
      return namedByPerson(call, userId, suggested, "read");
    } catch (error) {
      if (error instanceof Refused) return null;
      throw error;
    }
  };
  json(call.res, call.service.adopt({ store, namespace, server, entries, dryRun: dryRun === true, by: call.access.by, suggestible }));
}

export function reindex(call: MemoryCall): void {
  const userId = operator(call, "Reindexing memory is for the operator.");
  const name = optionalStore(call.input);
  // Every store is every store in use, those the operator may not read included: a server that lost its data lost theirs
  // too. The answer counts only what they may read, so that it says nothing of the rest.
  const readable = new Set(personStores(call.db, userId));
  const stores = name === undefined ? storesInUse(call.db) : [namedByPerson(call, userId, name)];
  const counts = { stores: 0, queued: 0 };
  for (const store of stores) {
    const queued = call.service.reindex(store);
    if (!readable.has(store)) continue;
    counts.stores += 1;
    counts.queued += queued;
  }
  json(call.res, counts);
}
