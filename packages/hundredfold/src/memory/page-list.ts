/**
 * A page of the entries a condition matches, and how many it matches. A cursor holds where the last entry shown stands
 * (its sort value and its id, which the viewer already has) and the time strength was measured at, so that paging holds
 * still while entries are added, archived or moved. It never holds a row number, which counts other stores' entries.
 */
import type { Database } from "better-sqlite3";
import type { EntryRow } from "./entries.js";
import type { Condition, PageSort } from "./page-query.js";
import { badRequest } from "./refusals.js";
import { STRENGTH_SQL } from "./strength.js";

export interface Cursor {
  sort: Exclude<PageSort, "relevance">;
  /** The time strength is measured at, the first page's. */
  asOf: string;
  key: string | number;
  id: string;
}

const badCursor = () => badRequest("cursor is not one this list gave");

/** A time as this list writes one, which is what SQLite is then given to measure from. */
const isTime = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;

const writeCursor = ({ sort, asOf, key, id }: Cursor): string => Buffer.from(JSON.stringify([sort, asOf, key, id])).toString("base64url");

export function readCursor(given: string, sort: PageSort): Cursor {
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(given, "base64url").toString("utf8"));
  } catch {
    throw badCursor();
  }
  const [from, asOf, key, id] = Array.isArray(parts) ? parts : [];
  const keyed = from === "strength" ? typeof key === "number" : typeof key === "string";
  if (from !== sort || !isTime(asOf) || !keyed || typeof id !== "string") throw badCursor();
  return { sort: from as Cursor["sort"], asOf, key: key as string | number, id };
}

export interface PageAsked {
  condition: Condition;
  sort: Cursor["sort"];
  limit: number;
  asOf: string;
  after?: Cursor;
}

export interface Page {
  rows: EntryRow[];
  total: number;
  nextCursor: string | null;
}

export function listPage(db: Database, { condition, sort, limit, asOf, after }: PageAsked): Page {
  const { sql, params } = condition;
  const total = db.prepare(`SELECT count(*) FROM memory_entries WHERE ${sql}`).pluck().get(params) as number;
  const key = sort === "newest" ? "created_at" : STRENGTH_SQL;
  const beyond = after ? `AND (${key}, id) < (@afterKey, @afterId)` : "";
  const found = db.prepare(
    `SELECT *, ${key} AS page_key FROM memory_entries WHERE ${sql} ${beyond} ORDER BY page_key DESC, id DESC LIMIT @take`,
  ).all({
    ...params, take: limit + 1,
    ...(sort === "strength" ? { now: asOf } : {}),
    ...(after ? { afterKey: after.key, afterId: after.id } : {}),
  }) as Array<EntryRow & { page_key: string | number }>;
  const rows = found.slice(0, limit);
  const last = rows.at(-1);
  const nextCursor = found.length > limit && last ? writeCursor({ sort, asOf, key: last.page_key, id: last.id }) : null;
  return { rows, total, nextCursor };
}
