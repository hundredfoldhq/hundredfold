/** The routes about one entry, by its id: read, edit, archive, restore, pin, move and delete for good. */
import { json } from "../gateway/route-helpers.js";
import { isPrivateStore, personEntryCan } from "./access.js";
import { confirmMoveBody } from "./confirm-move.js";
import { entryHistory, pinnedBySession } from "./activity.js";
import { presentEntry, presentHistory } from "./present.js";
import { badRequest, noSuchEntry, notAllowed, privateMark } from "./refusals.js";
import { checkText } from "./service.js";
import { personOnly, type MemoryCall } from "./request.js";
import { namedByPerson, privateRead } from "./store-routes.js";
import { checkKind, type EntryKind, type MemoryEntry, type StoreId } from "./types.js";

/**
 * The entry, when the caller may read it. One that is not there and one they may not read answer the same, and leave the
 * same line in Activity (FR-016).
 */
export function reach({ access, service }: MemoryCall, id: string): MemoryEntry {
  const store = service.storeOf(id);
  if (store === null || !access.read.includes(store)) throw noSuchEntry({ record: true, unnamed: true });
  return service.get({ stores: access.read, id });
}

export function mustChange({ access }: MemoryCall, entry: MemoryEntry): void {
  if (access.change.includes(entry.store)) return;
  const about = { entryId: entry.id, store: entry.store, target: entry.store };
  if (access.scope?.marked) throw privateMark(access.scope, about);
  throw notAllowed("You may read this entry but not change it.", about);
}

export function readEntry(call: MemoryCall): void {
  const { caller, db, res } = call;
  const entry = reach(call, call.id);
  const history = presentHistory(call.presenting, entryHistory(db, entry.id), call.access.read);
  const answer = { ...privateRead(call, [entry.store]), entry: presentEntry(call.presenting, entry), history };
  if (caller.kind === "session") {
    json(res, answer);
    return;
  }
  json(res, { ...answer, can: personEntryCan(db, caller.userId, entry.store, entry.archivedAt !== null) });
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
  json(call.res, { ...privateRead(call, [entry.store]), entry: presentEntry(call.presenting, call.service.get({ stores, id: entry.id })) });
}

/** A change to an entry the caller may read and change. Only a person's passes a pinned entry (plan M12). */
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

/** A person pins what they may change; a session only in the store it writes to, while it is not marked. */
function mustPin(call: MemoryCall, entry: MemoryEntry): void {
  mustChange(call, entry);
  if (call.access.pin.includes(entry.store)) return;
  const refusal = call.access.scope?.marked
    ? "A session that works with private content may not pin or unpin."
    : "A session pins and unpins only in the store it writes to.";
  throw notAllowed(refusal, { entryId: entry.id, store: entry.store });
}

/** A person's pin is a person's to remove: a session takes off only one that a session made, its own or another's. */
function mustUnpin(call: MemoryCall, entry: MemoryEntry): void {
  if (call.caller.kind === "person" || !entry.pinned || pinnedBySession(call.db, entry.id)) return;
  throw notAllowed("A person pinned this entry, so only a person may unpin it.", { entryId: entry.id, store: entry.store });
}

export function pinEntry(call: MemoryCall): void {
  const { pinned } = call.input;
  if (typeof pinned !== "boolean") throw badRequest("pinned must be true or false");
  const found = reach(call, call.id);
  mustPin(call, found);
  if (!pinned) mustUnpin(call, found);
  if (pinned && found.archivedAt !== null) throw notAllowed("Restore this entry before pinning it.", { entryId: found.id, store: found.store });
  answerEntry(call, call.service.pin({ stores: call.access.change, id: call.id, pinned, by: call.access.by }));
}

export function moveEntry(call: MemoryCall): void {
  const at = version(call.input);
  const { store, confirm } = call.input;
  if (typeof store !== "string" || store.trim() === "") throw badRequest("store is required");
  if (confirm !== undefined && typeof confirm !== "boolean") throw badRequest("confirm must be true or false");
  const found = reach(call, call.id);
  const userId = personOnly(call, "Only a person may move an entry.", { entryId: found.id });
  mustChange(call, found);
  const to = namedByPerson(call, userId, store);
  if (to !== found.store && confirm !== true && isPrivateStore(call.db, found.store)) {
    json(call.res, confirmMoveBody(call, [to], { moving: "this entry", them: "it" }), 409);
    return;
  }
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
  if (!personEntryCan(call.db, userId, found.store, true).delete) {
    throw notAllowed("You may not delete this entry for good.", { entryId: found.id, store: found.store });
  }
  call.service.remove({ stores: [found.store], id: call.id, version: at, by: call.access.by });
  json(call.res, { deleted: true });
}
