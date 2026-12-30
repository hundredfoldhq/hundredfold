/**
 * Adopting an existing bank into a store (FR-030): its entries keep their ids and strengths, and the store takes the
 * bank's namespace, so nothing has to be embedded again. A run is repeatable. A row may say which store its entry belongs
 * in, which is filed as a suggestion and moves nothing. Like the service, this takes the store it
 * is given and never asks who is asking. No reason it gives quotes what was sent, or says where what is taken is.
 */
import type { Database } from "better-sqlite3";
import { recordActivity } from "./activity.js";
import { findEntry } from "./entries.js";
import { queueDelete, queuePut } from "./outbox.js";
import { assertStoreTakesNew, ensureStore, namespaceOf } from "./stores.js";
import { MAX_NOTE_LENGTH, raiseSuggestion } from "./suggestions.js";
import { ARCHIVE_FLOOR } from "./strength.js";
import { checkKind, checkText, MemoryError, type Actor, type EntryKind, type StoreId } from "./types.js";

/** How many entries one request carries. */
export const MAX_BATCH = 500;

export interface AdoptInput {
  store: StoreId;
  namespace: string;
  /** The server in use, as `serverKey` gives it. */
  server: string;
  /** As they came: each is checked here. */
  entries: readonly unknown[];
  dryRun: boolean;
  by: Actor;
  /** The store a row's `suggest` names, or null when it is none the caller may read. */
  suggestible(name: string): StoreId | null;
}

export interface AdoptResult {
  adopted: number;
  skipped: number;
  /** Live entries among the adopted that are under the archive floor already. */
  fading: number;
  /** `line` counts from 1 within the request. */
  rejected: Array<{ line: number; reason: string }>;
}

interface Row {
  id: string;
  text: string;
  kind: EntryKind;
  writer: string | null;
  sessionId: string | null;
  createdAt: string;
  strength: number;
  recallCount: number;
  lastRecalledAt: string | null;
  archivedAt: string | null;
  suggest: { store: StoreId; note: string | null } | null;
}

class BadRow extends Error {}

/** The same words whatever has the id: it may be in a store the operator may not read. */
const ID_IN_USE = "this id is in use";

/** An id is put in a path, ours and the backend's, so it is held to what needs no care there. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_NAME_LENGTH = 128;
const MAX_RECALL_COUNT = 1_000_000_000;
/** A date, or a time that says its zone: without one it would be read as this machine's. */
const ISO = /^(\d{4})-(\d{2})-(\d{2})([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2}))?$/;

type Fields = Record<string, unknown>;

/** An export often writes `null` for what it does not have. */
const given = (value: unknown): boolean => value !== undefined && value !== null;

function idOf({ id }: Fields): string {
  if (typeof id !== "string" || !ID.test(id)) throw new BadRow("id must be 1 to 128 letters, digits, dots, dashes, colons or underscores");
  return id;
}

function nameOf(fields: Fields, field: string): string | null {
  const value = fields[field];
  if (!given(value)) return null;
  if (typeof value !== "string" || value.trim() === "" || value.length > MAX_NAME_LENGTH || /\p{Cc}/u.test(value)) {
    throw new BadRow(`${field} must be a name of at most ${MAX_NAME_LENGTH} characters`);
  }
  return value;
}

function timeOf(fields: Fields, field: string): string | null {
  const value = fields[field];
  if (!given(value)) return null;
  const parts = typeof value === "string" ? ISO.exec(value) : null;
  const at = parts ? Date.parse(value as string) : Number.NaN;
  // A day its month does not have would otherwise roll into the next.
  const real = parts !== null && new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]))).getUTCDate() === Number(parts[3]);
  if (Number.isNaN(at) || !real) throw new BadRow(`${field} must be an ISO 8601 date, or a time with its zone`);
  return new Date(at).toISOString();
}

function strengthOf({ strength }: Fields): number {
  if (!given(strength)) return 1;
  if (typeof strength !== "number" || !(strength >= 0 && strength <= 1)) throw new BadRow("strength must be a number from 0 to 1");
  return strength;
}

function countOf({ recallCount }: Fields): number {
  if (!given(recallCount)) return 0;
  if (!Number.isInteger(recallCount) || (recallCount as number) < 0 || (recallCount as number) > MAX_RECALL_COUNT) {
    throw new BadRow("recallCount must be a whole number, 0 or more");
  }
  return recallCount as number;
}

function archivedAtOf(fields: Fields, now: Date): string | null {
  const { archived } = fields;
  if (given(archived) && typeof archived !== "boolean") throw new BadRow("archived must be true or false");
  const at = timeOf(fields, "archivedAt");
  if (archived === true) return at ?? now.toISOString();
  if (at !== null) throw new BadRow("archivedAt is given for an entry that is not archived");
  return null;
}

function suggestOf({ suggest }: Fields, input: AdoptInput): Row["suggest"] {
  if (!given(suggest)) return null;
  const { store, note } = (typeof suggest === "object" ? suggest : {}) as Fields;
  const said = given(note) ? note : "";
  if (typeof store !== "string" || typeof said !== "string" || said.includes("\0") || [...said].length > MAX_NOTE_LENGTH) {
    throw new BadRow(`suggest takes a store and a note of at most ${MAX_NOTE_LENGTH} characters`);
  }
  const named = input.suggestible(store);
  // The same words for a store the caller may not read and for one there is none of.
  if (named === null) throw new BadRow("suggest names an unknown store");
  return { store: named, note: said.trim() || null };
}

function rowOf(value: unknown, input: AdoptInput, now: Date): Row {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new BadRow("not an object");
  const fields = value as Fields;
  const id = idOf(fields);
  const { text } = fields;
  const kind = given(fields.kind) ? fields.kind : "fact";
  checkText(text);
  checkKind(kind);
  return {
    id, text, kind,
    writer: nameOf(fields, "writer"),
    sessionId: nameOf(fields, "sessionId"),
    createdAt: timeOf(fields, "createdAt") ?? now.toISOString(),
    strength: strengthOf(fields),
    recallCount: countOf(fields),
    lastRecalledAt: timeOf(fields, "lastRecalledAt"),
    archivedAt: archivedAtOf(fields, now),
    suggest: suggestOf(fields, input),
  };
}

const exists = (db: Database, sql: string, ...values: string[]): boolean => db.prepare(sql).get(...values) !== undefined;

/**
 * Whether a row is to be added, or has been before: it is here, was adopted here and has moved since, or was deleted
 * for good. An id that means something else is in use.
 */
function isNew(db: Database, store: StoreId, id: string): boolean {
  const held = findEntry(db, id);
  if (held) {
    if (held.store === store || exists(db, "SELECT 1 FROM memory_activity WHERE entry_id = ? AND action = 'adopt' AND store = ?", id, store)) {
      return false;
    }
    throw new BadRow(ID_IN_USE);
  }
  if (exists(db, "SELECT 1 FROM memory_activity WHERE entry_id = ? AND action = 'delete'", id)) return false;
  if (exists(db, "SELECT 1 FROM memory_entries WHERE index_ref = ?", id)) throw new BadRow(ID_IN_USE);
  return true;
}

interface Sorted {
  adopt: Row[];
  skipped: number;
  /** Skipped, though the store holds the entry, so what the row suggests still applies. */
  present: Row[];
  rejected: AdoptResult["rejected"];
}

function sort(db: Database, input: AdoptInput, now: Date): Sorted {
  const sorted: Sorted = { adopt: [], skipped: 0, present: [], rejected: [] };
  const taken = new Set<string>();
  input.entries.forEach((value, index) => {
    try {
      const row = rowOf(value, input, now);
      if (!taken.has(row.id) && isNew(db, input.store, row.id)) {
        taken.add(row.id);
        sorted.adopt.push(row);
      } else {
        sorted.skipped += 1;
        sorted.present.push(row);
      }
    } catch (error) {
      if (!(error instanceof BadRow || error instanceof MemoryError)) throw error;
      sorted.rejected.push({ line: index + 1, reason: error.message });
    }
  });
  return sorted;
}

/** Whether a bank has been adopted into the store, which then keeps that bank's namespace. */
const isAdopted = (db: Database, store: StoreId): boolean =>
  exists(db, "SELECT 1 FROM memory_activity WHERE action = 'adopt' AND store = ?", store);

function assertNamespaceFree(db: Database, { store, namespace }: AdoptInput): void {
  const holder = db.prepare("SELECT id FROM memory_stores WHERE namespace = ?").pluck().get(namespace) as StoreId | undefined;
  if (holder !== undefined && holder !== store) throw new MemoryError("namespace_in_use", "That namespace is in use.");
  if (isAdopted(db, store) && namespaceOf(db, store) !== namespace) {
    throw new MemoryError("namespace_in_use", "This store was adopted from a bank with another namespace.");
  }
}

/** Everything the store has in another namespace is put into the bank's, as a move is: put, then delete the old copy. */
function leaveNamespace(db: Database, store: StoreId, namespace: string, now: Date): void {
  const rows = db.prepare("SELECT id, index_ref FROM memory_entries WHERE store = ? AND archived_at IS NULL").all(store) as
    Array<{ id: string; index_ref: string | null }>;
  const unindex = db.prepare("UPDATE memory_entries SET index_ref = NULL, index_state = 'pending' WHERE id = ?");
  for (const row of rows) {
    unindex.run(row.id);
    queuePut(db, row.id, now);
    if (row.index_ref !== null) queueDelete(db, { entryId: row.id, ref: row.index_ref, namespace }, now);
  }
}

/** The bank's namespace, and the server it is on, so that the next start does not index the bank again. */
function giveNamespace(db: Database, { store, namespace, server }: AdoptInput, now: Date): void {
  ensureStore(db, store, now);
  const before = namespaceOf(db, store)!;
  if (before !== namespace) leaveNamespace(db, store, before, now);
  db.prepare("UPDATE memory_stores SET namespace = ?, indexed_on = ? WHERE id = ?").run(namespace, server, store);
}

/** A live entry is trusted to be in the backend under its id, so it is indexed already. An archived one has no copy. */
function insert(db: Database, { store, by }: AdoptInput, row: Row, now: Date): void {
  const live = row.archivedAt === null;
  db.prepare(
    `INSERT INTO memory_entries (id, store, text, kind, writer_kind, writer, session_id, deposited, created_at, updated_at,
       version, strength_base, strength_at, recall_count, last_recalled_at, archived_at, archived_reason, index_ref, index_state)
     VALUES (?, ?, ?, ?, 'import', ?, ?, 0, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, store, row.text, row.kind, row.writer, row.sessionId, row.createdAt, row.createdAt, row.strength, now.toISOString(),
    row.recallCount, row.lastRecalledAt, row.archivedAt, live ? null : "import", live ? row.id : null, live ? "indexed" : "none");
  recordActivity(db, { action: "adopt", entryId: row.id, store, by }, now);
}

/** File what the rows suggest, for those whose entry is in this store and live. */
function suggestMoves(db: Database, store: StoreId, rows: readonly Row[], now: Date): void {
  for (const { id, suggest } of rows) {
    const held = suggest && findEntry(db, id);
    if (!held || held.store !== store || held.archived_at !== null || suggest.store === store) continue;
    raiseSuggestion(db, { entry: held, kind: "move", target: suggest.store, source: "import", note: suggest.note }, now);
  }
}

/** One batch, in one transaction. A dry run answers the same and changes nothing. */
export function adoptBatch(db: Database, input: AdoptInput, now: Date): AdoptResult {
  return db.transaction((): AdoptResult => {
    assertStoreTakesNew(db, input.store);
    assertNamespaceFree(db, input);
    const { adopt, skipped, present, rejected } = sort(db, input, now);
    if (!input.dryRun && adopt.length > 0) {
      // Before the first entry's Activity line, which is what says the store has been given its bank.
      if (!isAdopted(db, input.store)) giveNamespace(db, input, now);
      for (const row of adopt) insert(db, input, row, now);
    }
    if (!input.dryRun) suggestMoves(db, input.store, [...adopt, ...present], now);
    const fading = adopt.filter((row) => row.archivedAt === null && row.strength < ARCHIVE_FLOOR).length;
    return { adopted: adopt.length, skipped, fading, rejected };
  }).immediate();
}
