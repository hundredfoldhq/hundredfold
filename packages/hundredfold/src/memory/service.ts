/**
 * The memory service: what is remembered, and every change to it. Each change writes its Activity and its index jobs in
 * one transaction. It takes the stores it may use as an argument and never works out who is asking: that, and every
 * access rule, is its caller's.
 */
import crypto from "node:crypto";
import type { Database } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import { adoptBatch, type AdoptInput, type AdoptResult } from "./adopt.js";
import { recordActivity, recordRefusal, type ActivityRecord, type Refusal } from "./activity.js";
import type { MemoryBackend } from "./backend/types.js";
import { archiveRow, findEntry, toEntry, type EntryRow } from "./entries.js";
import { searchIndex, type FoundHit } from "./index-search.js";
import { announce, announceStores, type MemoryChangeAction } from "./live.js";
import { insertPut, queueDelete, queuePut } from "./outbox.js";
import { recallEntries, type RecallInput, type RecallResult } from "./recall.js";
import { forgetDeletedWords } from "./search-index.js";
import { reindexStore } from "./reindex.js";
import { assertStoreTakesNew, ensureStore, namespaceOf } from "./stores.js";
import { closeSuggestion, forgetSuggestions, raiseSuggestion, recheckDuplicatesOf, staleSuggestions, type Raise } from "./suggestions.js";
import { checkKind, checkText, MAX_TEXT_LENGTH, MemoryError, type Actor, type EntryKind, type MemoryEntry, type StoreId } from "./types.js";

export { checkText, MAX_TEXT_LENGTH };

export interface MemoryServiceDeps {
  /** The backend while its last check was `ok`, else null: nothing is sent to one that is not. */
  backend: () => MemoryBackend | null;
  now?: () => Date;
}

export interface WriteInput {
  stores: readonly StoreId[];
  /** One of `stores`. */
  store: StoreId;
  text: string;
  /** By default `fact`. */
  kind?: EntryKind;
  by: Actor;
  /** The rule that chose the store, for Activity. */
  rule?: string;
  /** A write into a private store by a session that may not read it, or does not carry its mark (FR-014). */
  deposit?: boolean;
}

/** A change to one entry, by id. */
export interface ChangeInput {
  stores: readonly StoreId[];
  id: string;
  /** The version the caller read. */
  version: number;
  by: Actor;
}

/** An edit or an archive. A pinned entry is refused both unless `allowPinned` is passed. */
export type PinGuardedInput = ChangeInput & {
  /** Only a person changes a pinned entry (plan M12), so a caller passes this for a person and for nobody else. */
  allowPinned?: boolean;
};

export type EditInput = PinGuardedInput & { text?: string; kind?: EntryKind };
export type MoveInput = ChangeInput & { to: StoreId };
export type PinInput = Omit<ChangeInput, "version"> & { pinned: boolean };

/** Some of a bulk move: each entry as `move` would take it, in one transaction. */
export interface MoveManyInput {
  stores: readonly StoreId[];
  ids: readonly string[];
  to: StoreId;
  by: Actor;
}

/** What somebody decided about an open suggestion, and what that does to its entry. */
export interface SettleInput {
  id: string;
  state: "accepted" | "changed" | "rejected";
  by: Actor;
  /** Nothing when rejected. */
  act?: { stores: readonly StoreId[]; entryId: string } & ({ to: StoreId } | { archive: true });
}

/** The stores a change to several entries touched, for the caller to announce once it is all done. */
export type TouchedStores = readonly StoreId[];

export interface MemoryService {
  write(input: WriteInput): MemoryEntry;
  get(input: { stores: readonly StoreId[]; id: string }): MemoryEntry;
  /** Which store an entry is in, for a caller that records a refusal. Never part of an answer to whoever asked. */
  storeOf(id: string): StoreId | null;
  recall(input: RecallInput): Promise<RecallResult>;
  edit(input: EditInput): MemoryEntry;
  /** An entry already archived is answered as it is. A pinned one loses its pin. */
  archive(input: PinGuardedInput): MemoryEntry;
  /** An entry already live is answered as it is. */
  restore(input: ChangeInput): MemoryEntry;
  /** Both the entry's store and `to` must be among `stores`. */
  move(input: MoveInput): MemoryEntry;
  /** Announces nothing: the caller says which stores changed once it has made every move. */
  moveMany(input: MoveManyInput): TouchedStores;
  /** Null when the suggestion is no longer open. Announces nothing, as `moveMany`. */
  settle(input: SettleInput): TouchedStores | null;
  /** File a suggestion, or answer the id of the same one already filed. */
  suggest(input: Raise): string;
  /** A caller asks who may pin first (`request-access.ts`). The entry must be live. */
  pin(input: PinInput): MemoryEntry;
  /** Delete an archived entry for good: its text leaves the entry, its history and the word index. */
  remove(input: ChangeInput): void;
  /** What the index finds in these stores, or null when it cannot answer. It changes and strengthens nothing. */
  search(input: { stores: readonly StoreId[]; query: string; limit: number }): Promise<FoundHit[] | null>;
  /** One batch of a bank being adopted into a store. */
  adopt(input: AdoptInput): AdoptResult;
  /** Queue what the store has in the index to be put there again. Answers how many entries. */
  reindex(store: StoreId): number;
  /** Put a refused request in Activity, under the store the caller names. */
  recordRefusal(refusal: Refusal): void;
}

interface Context {
  db: Database;
  now: Date;
  /** What to announce once the change is committed. */
  changed: Array<[MemoryChangeAction, string, StoreId]>;
}

const notFound = (): MemoryError => new MemoryError("not_found", "No such memory entry.");

const notAvailable = (): MemoryError => new MemoryError("store_not_available", "That store is not available.");

/** The entry, when it is in a store the caller may use. One that is not there and one that is elsewhere answer the same. */
function reachable(db: Database, stores: readonly StoreId[], id: string): EntryRow {
  const row = findEntry(db, id);
  if (!row || !stores.includes(row.store)) throw notFound();
  return row;
}

function atVersion(row: EntryRow, { stores, version }: ChangeInput, now: Date): EntryRow {
  if (row.version !== version) {
    throw new MemoryError("version_conflict", "This entry has changed since it was read.", toEntry(row, stores, now));
  }
  return row;
}

const reachableAt = ({ db, now }: Context, input: ChangeInput): EntryRow => atVersion(reachable(db, input.stores, input.id), input, now);

/** As {@link reachableAt}, refusing a pinned entry first, whatever version the caller read. */
function changeableAt({ db, now }: Context, input: PinGuardedInput): EntryRow {
  const row = reachable(db, input.stores, input.id);
  if (row.pinned_at !== null && input.allowPinned !== true) throw new MemoryError("pinned", "This entry is pinned.");
  return atVersion(row, input, now);
}

const read = ({ db, now }: Context, stores: readonly StoreId[], id: string): MemoryEntry => toEntry(findEntry(db, id)!, stores, now);

function log({ db, now }: Context, record: ActivityRecord): void {
  recordActivity(db, record, now);
}

function write(context: Context, input: WriteInput): MemoryEntry {
  const { db, now } = context;
  const kind = input.kind ?? "fact";
  if (!input.stores.includes(input.store)) throw notAvailable();
  checkText(input.text);
  checkKind(kind);
  assertStoreTakesNew(db, input.store);
  const id = `mem_${crypto.randomBytes(6).toString("hex")}`;
  const at = now.toISOString();
  ensureStore(db, input.store, now);
  db.prepare(
    `INSERT INTO memory_entries (id, store, text, kind, writer_kind, writer, session_id, todo_id, deposited, created_at,
       updated_at, version, strength_base, strength_at, recall_count, index_state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, 0, 'pending')`,
  ).run(id, input.store, input.text, kind, input.by.kind, input.by.id, input.by.sessionId ?? null, input.by.todoId ?? null,
    input.deposit ? 1 : 0, at, at, at);
  queuePut(db, id, now);
  log(context, { action: input.deposit ? "deposit" : "write", entryId: id, store: input.store, by: input.by, rule: input.rule });
  context.changed.push(["created", id, input.store]);
  return read(context, input.stores, id);
}

function checkEdit({ text, kind }: EditInput): void {
  if (text === undefined && kind === undefined) throw new MemoryError("bad_request", "text or kind is required");
  if (text !== undefined) checkText(text);
  if (kind !== undefined) checkKind(kind);
}

function edit(context: Context, input: EditInput): MemoryEntry {
  const { db, now } = context;
  checkEdit(input);
  const row = changeableAt(context, input);
  const text = input.text ?? row.text;
  const kind = input.kind ?? row.kind;
  // Only new words need indexing again, and an archived entry is not indexed at all.
  const reindex = text !== row.text && row.archived_at === null;
  const at = now.toISOString();
  db.prepare(
    `UPDATE memory_entries SET text = ?, kind = ?, strength_base = 1, strength_at = ?, updated_at = ?,
       version = version + 1, index_state = ? WHERE id = ?`,
  ).run(text, kind, at, at, reindex ? "pending" : row.index_state, row.id);
  if (reindex) queuePut(db, row.id, now);
  staleSuggestions(db, row.id);
  const detail = { before: row.text, after: text, ...(kind === row.kind ? {} : { kind: { before: row.kind, after: kind } }) };
  log(context, { action: "edit", entryId: row.id, store: row.store, by: input.by, detail });
  context.changed.push(["updated", row.id, row.store]);
  return read(context, input.stores, row.id);
}

function archive(context: Context, input: PinGuardedInput): MemoryEntry {
  const row = changeableAt(context, input);
  if (row.archived_at !== null) return toEntry(row, input.stores, context.now);
  archiveRow(context.db, row, input.by.kind === "person" ? "person" : "session", context.now);
  if (row.pinned_at !== null) log(context, { action: "unpin", entryId: row.id, store: row.store, by: input.by });
  log(context, { action: "archive", entryId: row.id, store: row.store, by: input.by });
  context.changed.push(["archived", row.id, row.store]);
  return read(context, input.stores, row.id);
}

function restore(context: Context, input: ChangeInput): MemoryEntry {
  const { db, now } = context;
  const row = reachableAt(context, input);
  if (row.archived_at === null) return toEntry(row, input.stores, now);
  const at = now.toISOString();
  db.prepare(
    `UPDATE memory_entries SET archived_at = NULL, archived_reason = NULL, strength_base = 1, strength_at = ?,
       updated_at = ?, version = version + 1, index_state = 'pending' WHERE id = ?`,
  ).run(at, at, row.id);
  recheckDuplicatesOf(db, row.id);
  queuePut(db, row.id, now);
  log(context, { action: "restore", entryId: row.id, store: row.store, by: input.by });
  context.changed.push(["restored", row.id, row.store]);
  return read(context, input.stores, row.id);
}

/** Put in the new namespace, then remove the old copy. An archived entry has no copy to move. */
function reindexMoved({ db, now }: Context, row: EntryRow): void {
  if (row.archived_at !== null) return;
  db.prepare("UPDATE memory_entries SET index_ref = NULL, index_state = 'pending' WHERE id = ?").run(row.id);
  insertPut(db, row.id, now);
  if (row.index_ref !== null) {
    queueDelete(db, { entryId: row.id, ref: row.index_ref, namespace: namespaceOf(db, row.store) }, now);
  }
}

/**
 * A pin comes off a live entry, which starts again at full strength: one that was pinned for long would otherwise be
 * faded by the next sweep. No words change, so the version does not. The line is filed under the store it was pinned in.
 */
function takePinOff({ db, now }: Context, row: EntryRow, by: Actor): void {
  db.prepare("UPDATE memory_entries SET pinned_at = NULL, pinned_by = NULL, strength_base = 1, strength_at = ? WHERE id = ?")
    .run(now.toISOString(), row.id);
  recordActivity(db, { action: "unpin", entryId: row.id, store: row.store, by }, now);
}

function move(context: Context, input: MoveInput): MemoryEntry {
  const { db, now } = context;
  const row = reachableAt(context, input);
  if (!input.stores.includes(input.to)) throw notAvailable();
  if (input.to === row.store) return toEntry(row, input.stores, now);
  assertStoreTakesNew(db, input.to);
  ensureStore(db, input.to, now);
  db.prepare("UPDATE memory_entries SET store = ?, moved_from = coalesce(moved_from, store), updated_at = ?, version = version + 1 WHERE id = ?")
    .run(input.to, now.toISOString(), row.id);
  // A pin is a decision about one store's sessions, so it does not travel.
  if (row.pinned_at !== null) takePinOff(context, row, input.by);
  staleSuggestions(db, row.id);
  reindexMoved(context, row);
  // A line for each side, so that each side's readers see the move and neither is told of a store it cannot read.
  log(context, { action: "move", entryId: row.id, store: row.store, target: input.to, by: input.by, detail: { direction: "out" } });
  log(context, { action: "move", entryId: row.id, store: input.to, target: row.store, by: input.by, detail: { direction: "in" } });
  // One for each side, neither naming the other.
  context.changed.push(["moved", row.id, row.store], ["moved", row.id, input.to]);
  return read(context, input.stores, row.id);
}

/** A pin changes no words and so no version, and a pinned entry is simply never faded. */
function pin(context: Context, input: PinInput): MemoryEntry {
  const { db, now } = context;
  const row = reachable(db, input.stores, input.id);
  if ((row.pinned_at !== null) === input.pinned) return toEntry(row, input.stores, now);
  if (input.pinned) {
    db.prepare("UPDATE memory_entries SET pinned_at = ?, pinned_by = ? WHERE id = ?")
      .run(now.toISOString(), input.by.id ?? input.by.kind, row.id);
    log(context, { action: "pin", entryId: row.id, store: row.store, by: input.by });
  } else {
    takePinOff(context, row, input.by);
  }
  context.changed.push([input.pinned ? "pinned" : "unpinned", row.id, row.store]);
  return read(context, input.stores, row.id);
}

/**
 * Nothing is queued: archiving queued the removal of the backend's copy, which carries its own ref, and a put still in
 * flight queues the removal of what it made when it finds no row. The word index follows the row by trigger, and is then
 * built again so that no word of it is left there. Activity keeps its lines, without the text.
 */
function remove(context: Context, input: ChangeInput): void {
  const { db } = context;
  const row = reachableAt(context, input);
  if (row.archived_at === null) throw new MemoryError("not_archived", "Only an archived entry can be deleted for good.");
  db.prepare("DELETE FROM memory_entries WHERE id = ?").run(row.id);
  forgetDeletedWords(db);
  db.prepare("UPDATE memory_activity SET detail = json_remove(detail, '$.before', '$.after') WHERE entry_id = ? AND detail IS NOT NULL")
    .run(row.id);
  forgetSuggestions(db, row.id);
  log(context, { action: "delete", entryId: row.id, store: row.store, by: input.by });
  context.changed.push(["deleted", row.id, row.store]);
}

function moveEach(context: Context, input: MoveManyInput): void {
  for (const id of input.ids) {
    const row = reachable(context.db, input.stores, id);
    move(context, { stores: input.stores, id, version: row.version, to: input.to, by: input.by });
  }
}

/** False when somebody else got there first. The decision is taken before the change, which makes the others stale. */
function settle(context: Context, input: SettleInput): boolean {
  const { db, now } = context;
  if (!closeSuggestion(db, { id: input.id, state: input.state, by: input.by.id }, now)) return false;
  const { act } = input;
  if (!act) return true;
  const { version } = reachable(db, act.stores, act.entryId);
  const change = { stores: act.stores, id: act.entryId, version, by: input.by };
  if ("to" in act) move(context, { ...change, to: act.to });
  else archive(context, { ...change, allowPinned: true });
  return true;
}

export function createMemoryService(deps: MemoryServiceDeps): MemoryService {
  const now = deps.now ?? (() => new Date());
  const committed = <Input, Answer>(run: (context: Context, input: Input) => Answer) => (input: Input) => {
    const db = initDb();
    const changed: Context["changed"] = [];
    const answer = db.transaction(() => run({ db, now: now(), changed }, input)).immediate();
    return { answer, changed };
  };
  const inTransaction = <Input, Answer>(run: (context: Context, input: Input) => Answer) => (input: Input): Answer => {
    const { answer, changed } = committed(run)(input);
    for (const change of changed) announce(...change);
    return answer;
  };
  const touched = (changed: Context["changed"]): TouchedStores => [...new Set(changed.map(([, , store]) => store))];
  return {
    write: inTransaction(write),
    get: ({ stores, id }) => toEntry(reachable(initDb(), stores, id), stores, now()),
    storeOf: (id) => findEntry(initDb(), id)?.store ?? null,
    recall: async (input) => recallEntries(initDb(), { backend: deps.backend, now }, input),
    edit: inTransaction(edit),
    archive: inTransaction(archive),
    restore: inTransaction(restore),
    move: inTransaction(move),
    moveMany: (input) => touched(committed(moveEach)(input).changed),
    settle: (input) => {
      const { answer, changed } = committed(settle)(input);
      return answer ? touched(changed) : null;
    },
    suggest: (input) => raiseSuggestion(initDb(), input, now()),
    pin: inTransaction(pin),
    remove: inTransaction(remove),
    search: (input) => searchIndex(initDb(), deps.backend(), input),
    adopt: (input) => {
      const result = adoptBatch(initDb(), input, now());
      // A bank's entries arrive hundreds at a time, so they are announced as one change to the store.
      if (!input.dryRun && result.adopted > 0) announceStores("created", [input.store]);
      return result;
    },
    reindex: (store) => reindexStore(initDb(), store, now()),
    recordRefusal: (refusal) => recordRefusal(initDb(), refusal, now()),
  };
}
