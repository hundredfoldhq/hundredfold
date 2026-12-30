/** What the Memory page lists: entries, stores and Activity (contracts/memory-api.md). People only. */
import { departmentSlugs } from "../gateway/known-departments.js";
import { json } from "../gateway/route-helpers.js";
import { isDepartmentArchived } from "../work-items/department-archive.js";
import { personStoreRole, personStores, privateBoardOfStore, shownStoreName } from "./access.js";
import { ACTIVITY_ACTIONS, type ActivityRow } from "./activity.js";
import { toEntry, type EntryRow } from "./entries.js";
import type { FoundHit } from "./index-search.js";
import { listPage, readCursor, type Page } from "./page-list.js";
import { pageCondition, pageLimit, readPageQuery, type PageQuery } from "./page-query.js";
import { MAX_FOUND, searchPage } from "./page-search.js";
import { presentEntry, presentLine } from "./present.js";
import { badRequest } from "./refusals.js";
import { personOnly, type MemoryCall } from "./request.js";
import { namedByPerson } from "./store-routes.js";
import { departmentOfStore } from "./store-names.js";
import { strengthAt } from "./strength.js";
import { boardStore, COMPANY_STORE, type StoreId } from "./types.js";

const PAGE_ONLY = "The Memory page is for people.";

/** The stores the request asks about: those it names, each one readable, or every readable one. */
function askedStores(call: MemoryCall, userId: string | undefined, names: readonly string[]): StoreId[] {
  if (names.length === 0) return personStores(call.db, userId);
  return [...new Set(names.map((name) => namedByPerson(call, userId, name, "read")))];
}

/** `readable` is every store the viewer may read, asked about or not: a store an entry was moved out of is named to them. */
function presentRows(call: MemoryCall, rows: readonly EntryRow[], readable: readonly StoreId[], now: Date) {
  return rows.map((row) => presentEntry(call.presenting, toEntry(row, readable, now)));
}

function listed(call: MemoryCall, userId: string | undefined, query: PageQuery) {
  const { db } = call;
  const sort = query.sort === "strength" ? "strength" as const : "newest" as const;
  const after = query.cursor === undefined ? undefined : readCursor(query.cursor, sort);
  const now = new Date();
  const asOf = after?.asOf ?? now.toISOString();
  const stores = askedStores(call, userId, query.stores);
  const condition = pageCondition({ db, viewer: call.presenting.viewer, stores, now: asOf }, query);
  const page: Page = listPage(db, { condition, sort, limit: query.limit, asOf, after });
  const entries = presentRows(call, page.rows, personStores(db, userId), now);
  return { entries, nextCursor: page.nextCursor, total: page.total, degraded: false };
}

/** The matches of a search by newest or by strength. */
function ordered(rows: EntryRow[], sort: PageQuery["sort"], now: Date): EntryRow[] {
  if (sort === "newest") return rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return rows.sort((a, b) => strengthAt(b, now) - strengthAt(a, now));
}

function searched(call: MemoryCall, userId: string | undefined, query: PageQuery, hits: FoundHit[] | null) {
  const { db } = call;
  const now = new Date();
  const stores = askedStores(call, userId, query.stores);
  const condition = pageCondition({ db, viewer: call.presenting.viewer, stores, now: now.toISOString() }, query);
  const found = db.transaction(() => searchPage(db, { stores, q: query.q!, condition, hits, now, limit: query.limit })).immediate();
  const page = query.sort === "relevance" ? found.best : ordered(found.all, query.sort, now).slice(0, query.limit);
  return {
    entries: presentRows(call, page, personStores(db, userId), now),
    nextCursor: null,
    total: found.all.length,
    // The index holds no archived entry, so their search is by words whatever state it is in.
    degraded: hits === null && query.state !== "archived",
  };
}

export async function listEntries(call: MemoryCall): Promise<void> {
  const userId = personOnly(call, PAGE_ONLY);
  const query = readPageQuery(call.query);
  if (query.q === undefined) {
    json(call.res, listed(call, userId, query));
    return;
  }
  const stores = askedStores(call, userId, query.stores);
  const hits = query.state === "archived" ? null : await call.service.search({ stores, query: query.q, limit: MAX_FOUND });
  // The index was awaited, so who is asking and what they may read are asked again before anything is answered.
  const now = call.again();
  if (now) await now.answer(() => json(now.res, searched(now, personOnly(now, PAGE_ONLY), query, hits)));
}

/** The company, every department there is, and every store in use. */
function knownStores({ db, presenting }: MemoryCall): StoreId[] {
  const departments = departmentSlugs(presenting.config).filter((department) => !isDepartmentArchived(db, department));
  const inUse = db.prepare("SELECT id FROM memory_stores").pluck().all() as StoreId[];
  return [...new Set([COMPANY_STORE, ...departments.map(boardStore), ...inUse])];
}

export function listStores(call: MemoryCall): void {
  const userId = personOnly(call, PAGE_ONLY);
  const { db } = call;
  const readable = knownStores(call).flatMap((id) => {
    const role = personStoreRole(db, userId, id);
    return role === null ? [] : [{ id, role }];
  });
  const counts = new Map((db.prepare(
    `SELECT store, count(*) - count(archived_at) AS entries, count(archived_at) AS archived FROM memory_entries
      WHERE store IN (SELECT value FROM json_each(?)) GROUP BY store`,
  ).all(JSON.stringify(readable.map((store) => store.id))) as Array<{ store: StoreId; entries: number; archived: number }>)
    .map((row) => [row.store, row]));
  const stores = readable.map(({ id, role }) => {
    const department = departmentOfStore(id);
    const board = privateBoardOfStore(db, id);
    const boardKind = board?.personalOwner ? "personal" : "board";
    return {
      id, name: shownStoreName(db, id), kind: department === null ? "company" : boardKind, private: board !== undefined,
      entries: counts.get(id)?.entries ?? 0, archived: counts.get(id)?.archived ?? 0,
      role, closed: isDepartmentArchived(db, department),
    };
  });
  stores.sort((a, b) => Number(b.kind === "company") - Number(a.kind === "company") || a.name.localeCompare(b.name));
  json(call.res, { stores });
}

/**
 * Every store the person may read, used or not, with any that a line is filed under. A refused request is filed under a
 * store that may never have been written to, a session's own before its first entry among them, and may name another.
 */
function activityStores(call: MemoryCall, userId: string | undefined): StoreId[] {
  const filed = call.db.prepare("SELECT DISTINCT store FROM memory_activity WHERE store IS NOT NULL").pluck().all() as StoreId[];
  return [...new Set([...knownStores(call), ...filed])].filter((store) => personStoreRole(call.db, userId, store) !== null);
}

interface ActivityQuery {
  stores: readonly StoreId[];
  actions: string[];
  actor?: string;
  before?: number;
  limit: number;
}

/**
 * Where the line a cursor names stands. Lines are never removed, so it holds its place even once the viewer may no
 * longer read it, and what comes after it is whatever they may read now.
 */
function placeOf({ db, query }: MemoryCall): number | undefined {
  const cursor = query.get("cursor") || undefined;
  if (cursor === undefined) return undefined;
  const place = db.prepare("SELECT id FROM memory_activity WHERE ref = ?").pluck().get(cursor) as number | undefined;
  if (place === undefined) throw badRequest("cursor is not one this list gave");
  return place;
}

function activityQuery(call: MemoryCall, userId: string | undefined): ActivityQuery {
  const actions = call.query.getAll("action").filter(Boolean);
  if (!actions.every((action) => (ACTIVITY_ACTIONS as readonly string[]).includes(action))) {
    throw badRequest(`action must be one of ${ACTIVITY_ACTIONS.join(", ")}`);
  }
  const before = placeOf(call);
  const limit = pageLimit(call.query);
  const names = call.query.getAll("store").filter(Boolean);
  const stores = names.length > 0 ? askedStores(call, userId, names) : activityStores(call, userId);
  return { stores, actions, actor: call.query.get("actor") || undefined, before, limit };
}

/**
 * Lines of these stores, newest first. A move is a line on each side; where both sides are asked about, the `out` line
 * alone stands for it.
 */
function activityRows({ db, presenting }: MemoryCall, { stores, actions, actor, before, limit }: ActivityQuery): ActivityRow[] {
  // Lines with no id of an actor are asked for by its kind. An id picks lines out only for a viewer who is told it.
  const named = actor !== undefined && presenting.viewer.toldAs(actor) === actor;
  const where = [
    "store IN (SELECT value FROM json_each(@stores))",
    "NOT (action = 'move' AND coalesce(json_extract(detail, '$.direction') = 'in' AND target IN (SELECT value FROM json_each(@stores)), 0))",
    ...(actions.length > 0 ? ["action IN (SELECT value FROM json_each(@actions))"] : []),
    ...(actor === undefined ? [] : [`(${named ? "actor = @actor OR " : ""}(actor IS NULL AND actor_kind = @actor))`]),
    ...(before === undefined ? [] : ["id < @before"]),
  ];
  return db.prepare(`SELECT * FROM memory_activity WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT @take`).all({
    stores: JSON.stringify(stores), actions: JSON.stringify(actions), actor, before, take: limit + 1,
  }) as ActivityRow[];
}

export function listActivity(call: MemoryCall): void {
  const userId = personOnly(call, PAGE_ONLY);
  const query = activityQuery(call, userId);
  const found = activityRows(call, query);
  const rows = found.slice(0, query.limit);
  const readable = activityStores(call, userId);
  json(call.res, {
    activity: rows.map((row) => presentLine(call.presenting, row, readable)),
    nextCursor: found.length > query.limit ? rows.at(-1)!.ref : null,
  });
}
