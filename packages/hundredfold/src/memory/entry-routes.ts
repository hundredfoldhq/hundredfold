/** The routes about one entry, by its id: read, edit, archive, restore, pin, move and delete for good. */
import { json } from "../gateway/route-helpers.js";
import { entryCan, isStoreClosed, personStoreRole } from "./access.js";
import { entryHistory } from "./activity.js";
import { presentEntry, presentHistory } from "./present.js";
import { badRequest, noSuchEntry, notAllowed } from "./refusals.js";
import { checkText } from "./service.js";
import { personOnly, type MemoryCall } from "./request.js";
import { namedByPerson } from "./store-routes.js";
import { checkKind, type EntryKind, type MemoryEntry, type StoreId } from "./types.js";

/**
 * The entry, when the caller may read it. One that is not there and one that is elsewhere answer the same. Both are
 * recorded, and one that is not there leaves the same line as one in a closed store.
 */
function reach({ access, db, service }: MemoryCall, id: string): MemoryEntry {
  const store = service.storeOf(id);
  if (store === null || isStoreClosed(db, store)) throw noSuchEntry({ record: true, unnamed: true });
  if (!access.read.includes(store)) throw noSuchEntry({ record: true, entryId: id, store });
  return service.get({ stores: access.read, id });
}

function mustChange({ access }: MemoryCall, entry: MemoryEntry): void {
  if (!access.change.includes(entry.store)) throw notAllowed("You may read this entry but not change it.", { entryId: entry.id, store: entry.store });
}

export function readEntry(call: MemoryCall): void {
  const { caller, db, res } = call;
  const entry = reach(call, call.id);
  const history = presentHistory(call.presenting, entryHistory(db, entry.id), call.access.read);
  const answer = { entry: presentEntry(call.presenting, entry), history };
  if (caller.kind === "session") {
    json(res, answer);
    return;
  }
  json(res, { ...answer, can: entryCan(personStoreRole(db, caller.userId, entry.store), entry.archivedAt !== null) });
}

function version(input: Record<string, unknown>): number {
  if (!Number.isInteger(input.version) || (input.version as number) < 1) throw badRequest("version must be the number the entry was read at");
  return input.version as number;
}

/** What the body asks, checked before the entry is looked for, so that it is judged alike whatever the id names. */
function editOf(input: Record<string, unknown>): { text?: string; kind?: EntryKind; version: number } {
  const { text, kind } = input;
  if (text === undefined && kind === undefined) throw badRequest("text or kind is required");
  if (text !== undefined) checkText(text);
  if (kind !== undefined) checkKind(kind);
  return { text: text as string | undefined, kind: kind as EntryKind | undefined, version: version(input) };
}

/**
 * The entry after a change, as this caller is answered. It is read again so that a store it was moved out of is named
 * to whoever may read it, and not only to whoever may change it.
 */
function answerEntry(call: MemoryCall, entry: MemoryEntry): void {
  const stores: StoreId[] = [...new Set([...call.access.read, entry.store])];
  json(call.res, { entry: presentEntry(call.presenting, call.service.get({ stores, id: entry.id })) });
}

/** A change to an entry the caller may read and change. Only a person's passes the pin (plan M12). */
function changeOf(call: MemoryCall): { stores: MemoryCall["access"]["change"]; id: string; by: MemoryCall["access"]["by"]; allowPinned: boolean } {
  mustChange(call, reach(call, call.id));
  return { stores: call.access.change, id: call.id, by: call.access.by, allowPinned: call.caller.kind === "person" };
}

export function editEntry(call: MemoryCall): void {
  const asked = editOf(call.input);
  answerEntry(call, call.service.edit({ ...changeOf(call), ...asked }));
}

export function archiveEntry(call: MemoryCall): void {
  const at = version(call.input);
  answerEntry(call, call.service.archive({ ...changeOf(call), version: at }));
}

export function restoreEntry(call: MemoryCall): void {
  const at = version(call.input);
  const found = reach(call, call.id);
  if (call.caller.kind === "session") throw notAllowed("Only a person may restore an entry.", { entryId: found.id });
  answerEntry(call, call.service.restore({ ...changeOf(call), version: at }));
}

export function pinEntry(call: MemoryCall): void {
  const { pinned } = call.input;
  if (typeof pinned !== "boolean") throw badRequest("pinned must be true or false");
  const found = reach(call, call.id);
  personOnly(call, "Only a person may pin an entry.", { entryId: found.id });
  mustChange(call, found);
  if (pinned && found.archivedAt !== null) throw notAllowed("Restore this entry before pinning it.", { entryId: found.id, store: found.store });
  answerEntry(call, call.service.pin({ stores: call.access.change, id: call.id, pinned, by: call.access.by }));
}

export function moveEntry(call: MemoryCall): void {
  const at = version(call.input);
  const { store } = call.input;
  if (typeof store !== "string" || store.trim() === "") throw badRequest("store is required");
  const found = reach(call, call.id);
  const userId = personOnly(call, "Only a person may move an entry.", { entryId: found.id });
  mustChange(call, found);
  const to = namedByPerson(call, userId, store);
  // The right to change both stores is settled above; `read` lets the answer name where the entry has been.
  const stores = [...new Set([...call.access.read, to])];
  answerEntry(call, call.service.move({ stores, id: call.id, version: at, to, by: call.access.by }));
}

/** Deleting for good is the operator's where the store is the company's or an open board's (FR-047). */
export function deleteEntry(call: MemoryCall): void {
  const at = version(call.input);
  if (call.input.confirm !== true) throw badRequest("confirm must be true");
  const found = reach(call, call.id);
  const userId = personOnly(call, "Only a person may delete an entry.", { entryId: found.id });
  if (!entryCan(personStoreRole(call.db, userId, found.store), true).delete) {
    throw notAllowed("You may not delete this entry for good.", { entryId: found.id, store: found.store });
  }
  call.service.remove({ stores: [found.store], id: call.id, version: at, by: call.access.by });
  json(call.res, { deleted: true });
}
