/** The routes about one entry, by its id: read, edit, archive and restore. */
import { json } from "../gateway/route-helpers.js";
import { entryCan, personStoreRole } from "./access.js";
import { entryHistory } from "./activity.js";
import { presentEntry, presentHistory } from "./present.js";
import { badRequest, noSuchEntry, notAllowed } from "./refusals.js";
import { checkText } from "./service.js";
import type { MemoryCall } from "./request.js";
import { checkKind, type EntryKind, type MemoryEntry } from "./types.js";

/**
 * The entry, when the caller may read it. One that is not there and one that is elsewhere answer the same; only the
 * second is recorded.
 */
function reach({ access, service }: MemoryCall, id: string): MemoryEntry {
  const store = service.storeOf(id);
  if (store === null) throw noSuchEntry();
  if (!access.read.includes(store)) throw noSuchEntry({ record: true, entryId: id, store });
  return service.get({ stores: access.read, id });
}

function mustChange({ access }: MemoryCall, entry: MemoryEntry): void {
  if (!access.change.includes(entry.store)) throw notAllowed("You may read this entry but not change it.", { entryId: entry.id, store: entry.store });
}

export async function readEntry(call: MemoryCall): Promise<void> {
  const { caller, db, res } = call;
  const entry = reach(call, call.id);
  const history = presentHistory(call.presenting, entryHistory(db, entry.id), call.access.read);
  const answer = { entry: presentEntry(call.presenting, entry), history };
  if (caller.kind === "session") return json(res, answer);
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

/** A change to an entry the caller may read and change. Only a person's passes the pin (plan M12). */
function changeOf(call: MemoryCall): { stores: MemoryCall["access"]["change"]; id: string; by: MemoryCall["access"]["by"]; allowPinned: boolean } {
  mustChange(call, reach(call, call.id));
  return { stores: call.access.change, id: call.id, by: call.access.by, allowPinned: call.caller.kind === "person" };
}

export async function editEntry(call: MemoryCall): Promise<void> {
  const input = await call.body();
  if (!input) return;
  const asked = editOf(input);
  const entry = call.service.edit({ ...changeOf(call), ...asked });
  json(call.res, { entry: presentEntry(call.presenting, entry) });
}

export async function archiveEntry(call: MemoryCall): Promise<void> {
  const input = await call.body();
  if (!input) return;
  const at = version(input);
  const entry = call.service.archive({ ...changeOf(call), version: at });
  json(call.res, { entry: presentEntry(call.presenting, entry) });
}

export async function restoreEntry(call: MemoryCall): Promise<void> {
  const input = await call.body();
  if (!input) return;
  const at = version(input);
  const found = reach(call, call.id);
  if (call.caller.kind === "session") throw notAllowed("Only a person may restore an entry.", { entryId: found.id });
  const entry = call.service.restore({ ...changeOf(call), version: at });
  json(call.res, { entry: presentEntry(call.presenting, entry) });
}
