/** The routes about one entry, by its id: read, edit, archive, restore, pin, move and delete for good. */
import { json } from "../gateway/route-helpers.js";
import { isPrivateStore, personEntryCan, storeReaders } from "./access.js";
import { entryHistory } from "./activity.js";
import { personName, presentEntry, presentHistory } from "./present.js";
import { badRequest, noSuchEntry, notAllowed, privateMark } from "./refusals.js";
import { checkText } from "./service.js";
import { personOnly, type MemoryCall } from "./request.js";
import { namedByPerson, privateRead } from "./store-routes.js";
import { checkKind, type EntryKind, type MemoryEntry, type StoreId } from "./types.js";

/**
 * The entry, when the caller may read it. One that is not there and one they may not read answer the same, and leave the
 * same line in Activity (FR-016).
 */
function reach({ access, service }: MemoryCall, id: string): MemoryEntry {
  const store = service.storeOf(id);
  if (store === null || !access.read.includes(store)) throw noSuchEntry({ record: true, unnamed: true });
  return service.get({ stores: access.read, id });
}

function mustChange({ access }: MemoryCall, entry: MemoryEntry): void {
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

/**
 * A move out of a private store shows the entry to the readers of where it goes, so it is asked for twice. They are named
 * as far as the mover may be told of them, and the rest are counted.
 */
function askToConfirm(call: MemoryCall, to: StoreId): void {
  const all = storeReaders(call.db, to);
  const told = all.filter((identity) => call.presenting.viewer.toldAs(identity) === identity);
  const others = all.length - told.length;
  json(call.res, {
    error: "Moving this entry out of a private store lets everyone who reads the target store read it. Send confirm: true to move it.",
    code: "confirm_move",
    readers: told.map((identity) => personName(call.db, identity)).sort(),
    ...(others > 0 ? { otherReaders: others } : {}),
  }, 409);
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
  if (to !== found.store && confirm !== true && isPrivateStore(call.db, found.store)) return askToConfirm(call, to);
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
