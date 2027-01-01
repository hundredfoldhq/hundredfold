/**
 * `POST /moves` (contracts/memory-api.md): the operator moves many entries at once, by id or by filter. It moves in small
 * batches, each its own transaction, so that the gateway goes on answering and a run cut short is finished by sending it
 * again: what has moved is in `to`, where a filter no longer matches it. Who is asking and what they may move is asked
 * again after every pause.
 */
import type { Database } from "better-sqlite3";
import { json } from "../gateway/route-helpers.js";
import { isPrivateStore, personStores } from "./access.js";
import { confirmMoveBody, moveReaders } from "./confirm-move.js";
import { findEntry, toEntry, type EntryRow } from "./entries.js";
import { announceStores } from "./live.js";
import { operator } from "./operator-routes.js";
import { bound } from "./page-query.js";
import { presentEntry } from "./present.js";
import { badRequest, Refused } from "./refusals.js";
import { inBatches, personOnly, type MemoryCall } from "./request.js";
import { namedByPerson } from "./store-routes.js";
import { assertStoreTakesNew } from "./stores.js";
import { checkKind, MemoryError, type StoreId } from "./types.js";

export const MAX_MOVES = 5000;
/** How many entries one transaction moves. Between them the gateway answers others, so this is kept small. */
const BATCH = 25;
const SAMPLE = 20;
/** Room for the longest id there may be, `MAX_MOVES` times over. */
export const MOVES_BODY_BYTES = MAX_MOVES * 160 + 64 * 1024;

const ONLY_OPERATOR = "Moving many entries at once is for the operator.";

type SkipReason = "not_found" | "already_there" | "not_allowed" | "changed" | "confirm_move" | "store_closed" | "store_not_available";

interface Skipped {
  id: string;
  reason: SkipReason;
}

interface Filter {
  store?: string;
  kind?: string;
  writer?: string;
  from?: string;
  until?: string;
  q?: string;
  /** True for the archived alone, false for the live alone; both when left out. */
  archived?: boolean;
}

interface Asked {
  to: string;
  ids?: string[];
  filter?: Filter;
  dryRun: boolean;
  confirm: boolean;
}

const FILTER_FIELDS = ["store", "kind", "writer", "from", "to", "q", "archived"];

function textField(filter: Record<string, unknown>, name: string): string | undefined {
  const value = filter[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "" || value.includes("\0")) throw badRequest(`filter.${name} must be a word or more`);
  return value;
}

/** A misspelt filter would otherwise move everything it was meant to leave. */
function checkFields(filter: Record<string, unknown>): void {
  const fields = Object.keys(filter);
  if (fields.length === 0 || !fields.every((field) => FILTER_FIELDS.includes(field))) {
    throw badRequest(`filter takes ${FILTER_FIELDS.join(", ")}, and at least one of them`);
  }
}

function filterOf(value: unknown): Filter {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw badRequest("filter must be an object");
  const filter = value as Record<string, unknown>;
  checkFields(filter);
  const { archived } = filter;
  if (archived !== undefined && typeof archived !== "boolean") throw badRequest("filter.archived must be true or false");
  const kind = textField(filter, "kind");
  if (kind !== undefined) checkKind(kind);
  const days = new URLSearchParams();
  for (const name of ["from", "to"]) days.set(name, textField(filter, name) ?? "");
  return {
    store: textField(filter, "store"), kind, writer: textField(filter, "writer"), q: textField(filter, "q"),
    from: bound(days, "from"), until: bound(days, "to"), archived,
  };
}

function idsOf(value: unknown): string[] {
  const fine = Array.isArray(value) && value.length > 0 && value.length <= MAX_MOVES && value.every((id) => typeof id === "string" && id !== "");
  if (!fine) throw badRequest(`ids must be a list of 1 to ${MAX_MOVES} entry ids`);
  return [...new Set(value as string[])];
}

function flag(input: Record<string, unknown>, name: string): boolean | undefined {
  const value = input[name];
  if (value !== undefined && typeof value !== "boolean") throw badRequest(`${name} must be true or false`);
  return value;
}

function askedOf(input: Record<string, unknown>): Asked {
  const { to, ids, filter } = input;
  if (typeof to !== "string" || to.trim() === "") throw badRequest("to is required");
  if ((ids === undefined) === (filter === undefined)) throw badRequest("send ids or filter, one of the two");
  const dryRun = flag(input, "dryRun");
  if (dryRun === undefined) throw badRequest("dryRun is required");
  return {
    to, dryRun, confirm: flag(input, "confirm") === true,
    ...(ids === undefined ? { filter: filterOf(filter) } : { ids: idsOf(ids) }),
  };
}

/** Every word of the query, split as the word index splits. A move takes nothing on a near meaning. */
const wordsOf = (query: string): string[] => [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean))];

/** Which entries a filter takes among these stores. Those already in `to` are never among them. */
function conditionOf(filter: Filter, stores: readonly StoreId[], to: StoreId): { sql: string; params: Record<string, unknown> } {
  const words = filter.q === undefined ? [] : wordsOf(filter.q);
  const state = filter.archived === undefined ? [] : [`archived_at IS ${filter.archived ? "NOT NULL" : "NULL"}`];
  const fields: Array<[unknown, string]> = [
    [filter.kind, "kind = @kind"],
    [filter.writer, "writer = @writer"],
    [filter.from, "created_at >= @from"],
    [filter.until, "created_at < @until"],
  ];
  // A query with no word in it matches nothing, rather than everything.
  const search = filter.q === undefined ? []
    : [words.length === 0 ? "0" : "rowid IN (SELECT rowid FROM memory_entries_fts WHERE memory_entries_fts MATCH @match)"];
  const sql = [
    "store IN (SELECT value FROM json_each(@stores))", "store <> @to",
    ...state, ...fields.filter(([value]) => value !== undefined).map(([, term]) => term), ...search,
  ].join(" AND ");
  return {
    sql,
    params: {
      stores: JSON.stringify(stores), to, kind: filter.kind, writer: filter.writer, from: filter.from, until: filter.until,
      match: words.map((word) => `"${word}"`).join(" AND "),
    },
  };
}

/** Where a request's entries go, and what the caller may take them out of, as things stand. */
interface Standing {
  to: StoreId;
  read: readonly StoreId[];
  change: readonly StoreId[];
  filter?: { sql: string; params: Record<string, unknown> };
}

function standing(call: MemoryCall, userId: string | undefined, asked: Asked): Standing {
  const to = namedByPerson(call, userId, asked.to);
  const { read, change } = call.access;
  if (!asked.filter) return { to, read, change };
  const named = asked.filter.store === undefined ? undefined : namedByPerson(call, userId, asked.filter.store);
  const stores = named === undefined ? change : change.filter((store) => store === named);
  return { to, read, change, filter: conditionOf(asked.filter, stores, to) };
}

interface Selected {
  ids: string[];
  matched: number;
  skipped: Skipped[];
  /** A private store is among those they leave. */
  leavesPrivate: boolean;
}

/** Why an id the request named is not moved. One the caller may not read answers as one there is none of. */
function passedOver(row: EntryRow | undefined, { to, read, change }: Standing): SkipReason | null {
  if (!row || !read.includes(row.store)) return "not_found";
  if (row.store === to) return "already_there";
  return change.includes(row.store) ? null : "not_allowed";
}

function selectIds(db: Database, ids: readonly string[], at: Standing): Omit<Selected, "leavesPrivate"> {
  const taken: string[] = [];
  const skipped: Skipped[] = [];
  for (const id of ids) {
    const reason = passedOver(findEntry(db, id), at);
    if (reason) skipped.push({ id, reason });
    else taken.push(id);
  }
  return { ids: taken, matched: taken.length, skipped };
}

/** The first `MAX_MOVES` in a fixed order, and how many there are in all. */
function selectFiltered(db: Database, { sql, params }: NonNullable<Standing["filter"]>): Omit<Selected, "leavesPrivate"> {
  const matched = db.prepare(`SELECT count(*) FROM memory_entries WHERE ${sql}`).pluck().get(params) as number;
  const ids = db.prepare(`SELECT id FROM memory_entries WHERE ${sql} ORDER BY created_at, id LIMIT ${MAX_MOVES}`).pluck().all(params) as string[];
  return { ids, matched, skipped: [] };
}

function select(db: Database, asked: Asked, at: Standing): Selected {
  const selected = at.filter ? selectFiltered(db, at.filter) : selectIds(db, asked.ids!, at);
  const stores = db.prepare("SELECT DISTINCT store FROM memory_entries WHERE id IN (SELECT value FROM json_each(?))")
    .pluck().all(JSON.stringify(selected.ids)) as StoreId[];
  return { ...selected, leavesPrivate: stores.some((store) => isPrivateStore(db, store)) };
}

/** Where things stand now, or why nothing more can go to `to`: the caller lost it, or it takes nothing new. */
function standingNow(call: MemoryCall, asked: Asked): Standing | SkipReason {
  try {
    const at = standing(call, personOnly(call, ONLY_OPERATOR), asked);
    assertStoreTakesNew(call.db, at.to);
    return at;
  } catch (error) {
    if (error instanceof Refused) return "store_not_available";
    if (error instanceof MemoryError && error.code === "store_closed") return "store_closed";
    throw error;
  }
}

/** Why an entry selected earlier is not moved now, if so. `matching` is what the filter still takes. */
function reasonNow({ db }: MemoryCall, asked: Asked, at: Standing, id: string, matching: Set<string> | null): SkipReason | null {
  const row = findEntry(db, id);
  const reason = passedOver(row, at);
  if (reason) return reason;
  if (matching && !matching.has(id)) return "changed";
  // It may have become private since the request was judged.
  return !asked.confirm && isPrivateStore(db, row!.store) ? "confirm_move" : null;
}

function stillMatching({ db }: MemoryCall, { filter }: Standing, ids: readonly string[]): Set<string> | null {
  if (!filter) return null;
  return new Set(db.prepare(`SELECT id FROM memory_entries WHERE ${filter.sql} AND id IN (SELECT value FROM json_each(@found))`)
    .pluck().all({ ...filter.params, found: JSON.stringify(ids) }) as string[]);
}

interface Tally {
  moved: string[];
  skipped: Skipped[];
  touched: Set<StoreId>;
}

/** Move what may still be moved of one batch, judged at the moment of moving. */
function moveBatch(call: MemoryCall, asked: Asked, ids: readonly string[], tally: Tally): void {
  const at = standingNow(call, asked);
  if (typeof at === "string") {
    tally.skipped.push(...ids.map((id) => ({ id, reason: at })));
    return;
  }
  const matching = stillMatching(call, at, ids);
  const movable: string[] = [];
  for (const id of ids) {
    const reason = reasonNow(call, asked, at, id, matching);
    if (reason) tally.skipped.push({ id, reason });
    else movable.push(id);
  }
  if (movable.length === 0) return;
  const stores = [...new Set([...at.read, at.to])];
  for (const store of call.service.moveMany({ stores, ids: movable, to: at.to, by: call.access.by })) tally.touched.add(store);
  tally.moved.push(...movable);
}

/** The first few of these entries, as the caller is shown them now. */
function sampleOf(call: MemoryCall, ids: readonly string[]) {
  // Asked here, since a store first used by this request is in use only now.
  const read = personStores(call.db, personOnly(call, ONLY_OPERATOR));
  const at = new Date();
  return ids.slice(0, SAMPLE).flatMap((id) => {
    const row = findEntry(call.db, id);
    return row && read.includes(row.store) ? [presentEntry(call.presenting, toEntry(row, read, at))] : [];
  });
}

export async function bulkMove(call: MemoryCall): Promise<void> {
  const userId = operator(call, ONLY_OPERATOR);
  const asked = askedOf(call.input);
  const at = standing(call, userId, asked);
  assertStoreTakesNew(call.db, at.to);
  const { ids, matched, skipped, leavesPrivate } = select(call.db, asked, at);
  if (asked.dryRun) {
    // Who the readers would be, so that one preview is enough before the call that asks to be confirmed.
    const readers = leavesPrivate ? moveReaders(call, [at.to]) : {};
    json(call.res, { matched, moved: 0, skipped, sample: sampleOf(call, ids), ...readers });
    return;
  }
  if (leavesPrivate && !asked.confirm) {
    json(call.res, confirmMoveBody(call, [at.to], { moving: "these entries", them: "them" }), 409);
    return;
  }
  const tally: Tally = { moved: [], skipped, touched: new Set() };
  const now = await inBatches(call, { items: ids, size: BATCH }, (at, batch) => moveBatch(at, asked, batch, tally))
    .finally(() => announceStores("moved", tally.touched));
  if (now) json(now.res, { matched, moved: tally.moved.length, skipped: tally.skipped, sample: sampleOf(now, tally.moved) });
}
