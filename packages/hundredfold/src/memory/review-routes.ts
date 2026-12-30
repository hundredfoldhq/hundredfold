/**
 * Review (contracts/memory-api.md, "Review"): what has been suggested about entries, what a person decides about it, and
 * a suggestion from a session or a person. A suggestion is shown only to whoever may read both the entry's store and the
 * one it suggests, and what a decision may do is asked at the moment of deciding.
 */
import type { Database } from "better-sqlite3";
import { json } from "../gateway/route-helpers.js";
import { isPrivateStore, personStoreRole, personStores } from "./access.js";
import { confirmMoveBody } from "./confirm-move.js";
import { findEntry, toEntry, type EntryRow } from "./entries.js";
import { mustChange, reach } from "./entry-routes.js";
import { announceStores } from "./live.js";
import { pageLimit } from "./page-query.js";
import { presentEntry } from "./present.js";
import { badRequest, notAllowed, privateMark, Refused } from "./refusals.js";
import { inBatches, personOnly, type MemoryCall } from "./request.js";
import type { SettleInput } from "./service.js";
import { namedByPerson, suggestedBySession } from "./store-routes.js";
import { assertStoreTakesNew } from "./stores.js";
import { findSuggestion, MAX_NOTE_LENGTH, SUGGESTION_KINDS, type SuggestionKind, type SuggestionRow } from "./suggestions.js";
import { MemoryError, type StoreId } from "./types.js";

export const MAX_DECISIONS = 5000;
const BATCH = 25;
/** Room for `MAX_DECISIONS` of them. */
export const DECIDE_BODY_BYTES = MAX_DECISIONS * 256 + 64 * 1024;

const REVIEW_IS_FOR_PEOPLE = "The review list is for people.";

interface Condition {
  /** Over `memory_suggestions AS s JOIN memory_entries AS e`. */
  sql: string;
  params: Record<string, unknown>;
}

const OPEN = "memory_suggestions AS s JOIN memory_entries AS e ON e.id = s.entry_id";

/** The open suggestions this person is shown, of these stores when some are named. */
function listedCondition(db: Database, userId: string | undefined, asked: readonly StoreId[]): Condition {
  const may = (store: StoreId): boolean => personStoreRole(db, userId, store) !== null;
  const column = (sql: string): StoreId[] => (db.prepare(sql).pluck().all() as StoreId[]).filter(may);
  const held = column(`SELECT DISTINCT e.store FROM ${OPEN} WHERE s.state = 'open'`);
  const targets = column("SELECT DISTINCT target FROM memory_suggestions WHERE state = 'open' AND kind = 'move'");
  const stores = asked.length === 0 ? held : held.filter((store) => asked.includes(store));
  return {
    // A duplicate's other entry is in the same store, since moving either makes it stale.
    sql: `s.state = 'open' AND e.archived_at IS NULL AND e.store IN (SELECT value FROM json_each(@stores))
      AND (s.kind <> 'move' OR s.target IN (SELECT value FROM json_each(@targets)))`,
    params: { stores: JSON.stringify(stores), targets: JSON.stringify(targets) },
  };
}

/** Where the last suggestion of a page stands, which holds its place when it has since been decided. */
function readCursor(given: string): { at: string; after: string } {
  try {
    const parts = JSON.parse(Buffer.from(given, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(parts) && parts.length === 2 && parts.every((part) => typeof part === "string")) {
      return { at: parts[0] as string, after: parts[1] as string };
    }
  } catch { /* said below */ }
  throw badRequest("cursor is not one this list gave");
}

const writeCursor = (row: SuggestionRow): string => Buffer.from(JSON.stringify([row.created_at, row.id])).toString("base64url");

function kindAsked(call: MemoryCall): SuggestionKind | undefined {
  const kind = call.query.get("kind") || undefined;
  if (kind !== undefined && !(SUGGESTION_KINDS as readonly string[]).includes(kind)) {
    throw badRequest(`kind must be one of ${SUGGESTION_KINDS.join(", ")}`);
  }
  return kind as SuggestionKind | undefined;
}

function pageOf({ db, query }: MemoryCall, condition: Condition, ask: { kind?: SuggestionKind; limit: number }): SuggestionRow[] {
  const cursor = query.get("cursor") || undefined;
  const after = cursor === undefined ? undefined : readCursor(cursor);
  const terms = [
    condition.sql,
    ...(ask.kind ? ["s.kind = @kind"] : []),
    ...(after ? ["(s.created_at, s.id) < (@at, @after)"] : []),
  ];
  return db.prepare(`SELECT s.* FROM ${OPEN} WHERE ${terms.join(" AND ")} ORDER BY s.created_at DESC, s.id DESC LIMIT @take`)
    .all({ ...condition.params, ...after, kind: ask.kind, take: ask.limit + 1 }) as SuggestionRow[];
}

/** How many of each kind the viewer is listed. It counts nothing they are not. */
function countsOf(db: Database, condition: Condition): Record<SuggestionKind, number> {
  const found = db.prepare(`SELECT s.kind, count(*) AS held FROM ${OPEN} WHERE ${condition.sql} GROUP BY s.kind`)
    .all(condition.params) as Array<{ kind: SuggestionKind; held: number }>;
  const counts = { move: 0, personal: 0, duplicate: 0 };
  for (const { kind, held } of found) counts[kind] = held;
  return counts;
}

export function listReview(call: MemoryCall): void {
  const { db } = call;
  const userId = personOnly(call, REVIEW_IS_FOR_PEOPLE);
  const ask = { kind: kindAsked(call), limit: pageLimit(call.query) };
  const named = call.query.getAll("store").filter(Boolean).map((name) => namedByPerson(call, userId, name, "read"));
  const condition = listedCondition(db, userId, named);
  const found = pageOf(call, condition, ask);
  const rows = found.slice(0, ask.limit);
  const readable = personStores(db, userId);
  const now = new Date();
  json(call.res, {
    suggestions: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      entry: presentEntry(call.presenting, toEntry(findEntry(db, row.entry_id)!, readable, now)),
      target: row.target,
      source: row.source,
      note: row.note,
    })),
    counts: countsOf(db, condition),
    nextCursor: found.length > ask.limit ? writeCursor(rows.at(-1)!) : null,
  });
}

type Decision = "accept" | "change" | "reject";

interface Asked {
  id: string;
  decision: Decision;
  target?: string;
}

function decisionOf(value: unknown): Asked {
  const { id, decision, target } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const fine = typeof id === "string" && id !== "" && (decision === "accept" || decision === "change" || decision === "reject")
    && (target === undefined || typeof target === "string");
  if (!fine) throw badRequest("each decision takes id, decision (accept, change or reject) and, for change, target");
  return { id: id as string, decision: decision as Decision, target: target as string | undefined };
}

function decisionsOf(input: Record<string, unknown>): { decisions: Asked[]; confirm: boolean } {
  const { decisions, confirm } = input;
  if (!Array.isArray(decisions) || decisions.length === 0 || decisions.length > MAX_DECISIONS) {
    throw badRequest(`decisions must be a list of 1 to ${MAX_DECISIONS}`);
  }
  if (confirm !== undefined && typeof confirm !== "boolean") throw badRequest("confirm must be true or false");
  return { decisions: decisions.map(decisionOf), confirm: confirm === true };
}

/** `stale` is every one there is no longer anything to decide about: unknown, decided, changed, or not theirs to see. */
type Code = "stale" | "not_allowed" | "no_target" | "bad_request" | "store_not_available" | "store_closed" | "confirm_move";

interface Found {
  suggestion: SuggestionRow;
  row: EntryRow;
}

/** The suggestion and its entry, while it is open and this person is shown it. */
function shown({ db }: MemoryCall, userId: string | undefined, id: string): Found | null {
  const suggestion = findSuggestion(db, id);
  if (!suggestion || suggestion.state !== "open") return null;
  const row = findEntry(db, suggestion.entry_id);
  if (!row || row.archived_at !== null) return null;
  const may = (store: StoreId): boolean => personStoreRole(db, userId, store) !== null;
  const hidden = !may(row.store) || (suggestion.kind === "move" && !may(suggestion.target!));
  return hidden ? null : { suggestion, row };
}

/** What a decision would do. */
interface Plan {
  state: SettleInput["state"];
  found: Found;
  /** The store the entry moves to. */
  to?: StoreId;
  archive?: true;
}

type Target = { to: StoreId | null } | Code;

/** A store the person may move the entry into, or why not. */
function destination(call: MemoryCall, userId: string | undefined, name: string): Target {
  try {
    const store = namedByPerson(call, userId, name);
    assertStoreTakesNew(call.db, store);
    return { to: store };
  } catch (error) {
    if (error instanceof Refused) return "store_not_available";
    if (error instanceof MemoryError && error.code === "store_closed") return "store_closed";
    throw error;
  }
}

/** The store this decision moves the entry to, null to archive a duplicate, or why it cannot be done. */
function movesTo(call: MemoryCall, userId: string | undefined, asked: Asked, { suggestion, row }: Found): Target {
  const change = asked.decision === "change";
  if (suggestion.kind === "duplicate") return change ? "bad_request" : { to: null };
  const name = change ? asked.target : suggestion.target;
  if (!name) return change ? "bad_request" : "no_target";
  const target = destination(call, userId, name);
  return typeof target !== "string" && target.to === row.store ? "bad_request" : target;
}

function planOf(call: MemoryCall, userId: string | undefined, asked: Asked): Plan | Code {
  const found = shown(call, userId, asked.id);
  if (!found) return "stale";
  if (!call.access.change.includes(found.row.store)) return "not_allowed";
  if (asked.decision === "reject") return { state: "rejected", found };
  const target = movesTo(call, userId, asked, found);
  if (typeof target === "string") return target;
  const state = asked.decision === "change" ? "changed" : "accepted";
  return target.to === null ? { state, found, archive: true } : { state, found, to: target.to };
}

/** Whether the plan takes an entry out of a private store. */
const leavesPrivate = ({ db }: MemoryCall, plan: Plan): boolean => plan.to !== undefined && isPrivateStore(db, plan.found.row.store);

function actOf(call: MemoryCall, { found, to, archive }: Plan): SettleInput["act"] {
  if (to === undefined && !archive) return undefined;
  const target = { entryId: found.row.id, stores: [...new Set([...call.access.read, ...(to === undefined ? [] : [to])])] };
  return to === undefined ? { ...target, archive: true } : { ...target, to };
}

interface Result {
  id: string;
  ok: boolean;
  code?: Code;
}

interface Tally {
  results: Result[];
  touched: Set<StoreId>;
}

/** Decide one, as things stand at this moment. */
function decide(call: MemoryCall, asked: Asked, confirm: boolean, tally: Tally): void {
  const userId = personOnly(call, REVIEW_IS_FOR_PEOPLE);
  const fail = (code: Code): void => void tally.results.push({ id: asked.id, ok: false, code });
  const plan = planOf(call, userId, asked);
  if (typeof plan === "string") return fail(plan);
  if (!confirm && leavesPrivate(call, plan)) return fail("confirm_move");
  const touched = call.service.settle({ id: asked.id, state: plan.state, by: call.access.by, act: actOf(call, plan) });
  if (!touched) return fail("stale");
  for (const store of touched) tally.touched.add(store);
  tally.results.push({ id: asked.id, ok: true });
}

/** The store this decision would move an entry to out of a private store, if it would. */
function leavingFor(call: MemoryCall, userId: string | undefined, asked: Asked): StoreId | null {
  const { db } = call;
  // Only what is in a private store is looked into.
  const entryId = findSuggestion(db, asked.id)?.entry_id;
  const store = entryId === undefined ? undefined : findEntry(db, entryId)?.store;
  if (store === undefined || !isPrivateStore(db, store)) return null;
  const plan = planOf(call, userId, asked);
  return typeof plan !== "string" && leavesPrivate(call, plan) ? plan.to! : null;
}

/**
 * Look through the decisions, a batch at a time, for any that would take an entry out of a private store unconfirmed, and
 * answer 409 when one would. Undefined once the request has been answered, else the request as it stands now.
 */
async function askToConfirm(call: MemoryCall, decisions: readonly Asked[]): Promise<MemoryCall | undefined> {
  const targets = new Set<StoreId>();
  const now = await inBatches(call, { items: decisions, size: BATCH }, (at, batch) => {
    const userId = personOnly(at, REVIEW_IS_FOR_PEOPLE);
    for (const asked of batch) {
      const to = leavingFor(at, userId, asked);
      if (to !== null) targets.add(to);
    }
  });
  if (!now || targets.size === 0) return now;
  json(now.res, confirmMoveBody(now, [...targets], { moving: "these entries", them: "them" }), 409);
  return undefined;
}

export async function decideReview(call: MemoryCall): Promise<void> {
  personOnly(call, REVIEW_IS_FOR_PEOPLE);
  const { decisions, confirm } = decisionsOf(call.input);
  const asking = confirm ? call : await askToConfirm(call, decisions);
  if (!asking) return;
  const tally: Tally = { results: [], touched: new Set() };
  const now = await inBatches(asking, { items: decisions, size: BATCH }, (at, batch) => {
    for (const asked of batch) decide(at, asked, confirm, tally);
  }).finally(() => announceStores("updated", tally.touched));
  if (now) json(now.res, { results: tally.results });
}

function noteOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.includes("\0")) throw badRequest("note must be text");
  if ([...value].length > MAX_NOTE_LENGTH) throw new MemoryError("too_long", `note is over ${MAX_NOTE_LENGTH} characters`);
  return value.trim() || null;
}

/** A session may suggest for an entry its scope covers, a marked one only in its private store; a person who may change it. */
function suggestionTarget(call: MemoryCall, entry: ReturnType<typeof reach>, name: string): StoreId {
  if (call.caller.kind === "person") {
    mustChange(call, entry);
    return namedByPerson(call, call.caller.userId, name, "read");
  }
  const about = { entryId: entry.id, store: entry.store, target: entry.store };
  if (call.access.scope?.marked && !call.access.change.includes(entry.store)) throw privateMark(call.access.scope, about);
  return suggestedBySession(call, name);
}

export function postSuggestion(call: MemoryCall): void {
  const { entryId, target, note } = call.input;
  if (typeof entryId !== "string" || entryId === "") throw badRequest("entryId is required");
  if (typeof target !== "string" || target.trim() === "") throw badRequest("target is required");
  const said = noteOf(note);
  const entry = reach(call, entryId);
  const store = suggestionTarget(call, entry, target);
  if (entry.archivedAt !== null) throw notAllowed("This entry is archived, so nothing can be suggested for it.", { entryId, store: entry.store });
  if (store === entry.store) throw badRequest("the entry is already in that store");
  const id = call.service.suggest({ entry, kind: "move", target: store, source: "api", note: said });
  json(call.res, { id }, 201);
}
