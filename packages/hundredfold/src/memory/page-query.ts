/**
 * What the Memory page asks of the entries it lists (contracts/memory-api.md, `GET /entries`), and the one condition that
 * answers it. The count, the page, its cursor and a word search all use that condition, so that none of them can match
 * an entry the others do not.
 *
 * Provenance is decided per viewer in code. A filter by it is therefore settled here, by the same questions that put null
 * in an answer, before the condition is built: a Todo or session the viewer is not shown matches nothing, and a project
 * matches only through the Todos the viewer is shown.
 */
import type { Database } from "better-sqlite3";
import { isTodoId } from "../work-items/id.js";
import { projectFilterCondition } from "../work-items/project-filter.js";
import { findProject } from "../work-items/project-model.js";
import { readProjectRef } from "../work-items/project-ref.js";
import type { ProvenanceViewer } from "./provenance.js";
import { badRequest } from "./refusals.js";
import { STRENGTH_SQL } from "./strength.js";
import { checkKind, type EntryKind, type StoreId } from "./types.js";

export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;
const MAX_PROJECTS = 50;
const MAX_QUERY_LENGTH = 4000;

export type PageState = "live" | "archived" | "pinned";
export type PageSort = "relevance" | "newest" | "strength";

export interface PageQuery {
  /** As the request named them; none means every store the viewer may read. */
  stores: string[];
  q?: string;
  kind?: EntryKind;
  writer?: string;
  /** Created at or after. */
  from?: string;
  /** Created before. */
  until?: string;
  minStrength?: number;
  maxStrength?: number;
  todo?: string;
  session?: string;
  projects: string[];
  state: PageState;
  sort: PageSort;
  limit: number;
  cursor?: string;
}

const text = (params: URLSearchParams, name: string): string | undefined => params.get(name) || undefined;

export function pageLimit(params: URLSearchParams): number {
  const given = text(params, "limit");
  if (given === undefined) return DEFAULT_PAGE;
  const limit = Number(given);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) throw badRequest(`limit must be a whole number from 1 to ${MAX_PAGE}`);
  return limit;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A time, or a day. A day `to` takes all of it, so the bound above is always exclusive. */
export function bound(params: URLSearchParams, name: "from" | "to"): string | undefined {
  const given = text(params, name);
  if (given === undefined) return undefined;
  const past = name === "to" ? (DAY.test(given) ? 86_400_000 : 1) : 0;
  const at = new Date(Date.parse(given) + past);
  if (Number.isNaN(at.getTime())) throw badRequest(`${name} must be a date or a time`);
  return at.toISOString();
}

function strength(params: URLSearchParams, name: "minStrength" | "maxStrength"): number | undefined {
  const given = text(params, name);
  if (given === undefined) return undefined;
  const value = Number(given);
  if (!(value >= 0 && value <= 1)) throw badRequest(`${name} must be from 0 to 1`);
  return value;
}

function stateOf(params: URLSearchParams): PageState {
  const state = text(params, "state") ?? "live";
  if (state !== "live" && state !== "archived" && state !== "pinned") throw badRequest("state must be live, archived or pinned");
  return state;
}

function sortOf(params: URLSearchParams, q: string | undefined): PageSort {
  const sort = text(params, "sort") ?? (q === undefined ? "newest" : "relevance");
  if (sort !== "relevance" && sort !== "newest" && sort !== "strength") throw badRequest("sort must be relevance, newest or strength");
  if (sort === "relevance" && q === undefined) throw badRequest("sort=relevance needs q");
  return sort;
}

function kindOf(params: URLSearchParams): EntryKind | undefined {
  const kind = text(params, "kind");
  if (kind !== undefined && kind !== "fact" && kind !== "log") checkKind(kind);
  return kind as EntryKind | undefined;
}

function searchText(params: URLSearchParams): string | undefined {
  const q = params.get("q")?.trim() || undefined;
  if (q !== undefined && (q.length > MAX_QUERY_LENGTH || q.includes("\0"))) throw badRequest("q is too long or unreadable");
  return q;
}

export function readPageQuery(params: URLSearchParams): PageQuery {
  const q = searchText(params);
  const cursor = text(params, "cursor");
  if (q !== undefined && cursor !== undefined) throw badRequest("a search has no cursor");
  const projects = params.getAll("project").filter(Boolean);
  if (projects.length > MAX_PROJECTS) throw badRequest(`at most ${MAX_PROJECTS} projects`);
  return {
    stores: params.getAll("store").filter(Boolean),
    q, cursor, projects,
    kind: kindOf(params),
    writer: text(params, "writer"),
    from: bound(params, "from"),
    until: bound(params, "to"),
    minStrength: strength(params, "minStrength"),
    maxStrength: strength(params, "maxStrength"),
    todo: text(params, "todo"),
    session: text(params, "session"),
    state: stateOf(params),
    sort: sortOf(params, q),
    limit: pageLimit(params),
  };
}

export interface Condition {
  /** Over `memory_entries`, with every value named. */
  sql: string;
  params: Record<string, unknown>;
}

export interface Matching {
  db: Database;
  viewer: ProvenanceViewer;
  /** The stores asked about, each one the viewer may read. */
  stores: readonly StoreId[];
  /** The time strength is measured at. */
  now: string;
}

const STATES: Record<PageState, string> = {
  live: "archived_at IS NULL", archived: "archived_at IS NOT NULL", pinned: "pinned_at IS NOT NULL",
};

/** The ref a project value stands for, when the viewer may be told that board's names; else it names nothing. */
function namedRef(db: Database, viewer: ProvenanceViewer, value: string): string | undefined {
  const byId = findProject(db, value);
  if (byId) return viewer.seesBoard(byId.department) ? byId.ref : undefined;
  const target = readProjectRef(db, value);
  if (!target || target.project === "unnamed" || !viewer.seesBoard(target.department)) return undefined;
  return target.project === "none" ? `${target.department}:-` : target.project.ref;
}

/** The Todos of the asked projects that an entry of these stores came from and that the viewer is shown. */
function projectTodos(match: Matching, values: readonly string[]): string[] {
  const { db, viewer, stores } = match;
  const refs = values.map((value) => namedRef(db, viewer, value)).filter((ref): ref is string => ref !== undefined);
  if (refs.length === 0) return [];
  const condition = projectFilterCondition(refs);
  const found = db.prepare(
    `SELECT DISTINCT todo_id FROM memory_entries WHERE store IN (SELECT value FROM json_each(?))
       AND todo_id IN (SELECT id FROM work_items WHERE ${condition.sql})`,
  ).pluck().all(JSON.stringify(stores), ...condition.values) as string[];
  return found.filter((id) => viewer.seesTodo(id));
}

interface Term {
  sql: string;
  params?: Record<string, unknown>;
}

const NOTHING: Term = { sql: "0" };

function provenanceTerms(match: Matching, query: PageQuery): Term[] {
  const { viewer } = match;
  const terms: Term[] = [];
  if (query.todo !== undefined) {
    const todo = query.todo.toUpperCase();
    terms.push(isTodoId(todo) && viewer.seesTodo(todo) ? { sql: "todo_id = @todo", params: { todo } } : NOTHING);
  }
  if (query.writer !== undefined) {
    terms.push(viewer.toldAs(query.writer) === query.writer ? { sql: "writer = @writer", params: { writer: query.writer } } : NOTHING);
  }
  if (query.session !== undefined) {
    terms.push(viewer.seesSession(query.session) ? { sql: "session_id = @session", params: { session: query.session } } : NOTHING);
  }
  if (query.projects.length > 0) {
    const todos = JSON.stringify(projectTodos(match, query.projects));
    terms.push({ sql: "todo_id IN (SELECT value FROM json_each(@todos))", params: { todos } });
  }
  return terms;
}

/** Each filter of an entry's own fields that was asked. */
function fieldTerms(query: PageQuery, now: string): Term[] {
  const fields: Array<[string, unknown, string]> = [
    ["kind", query.kind, "kind = @kind"],
    ["from", query.from, "created_at >= @from"],
    ["until", query.until, "created_at < @until"],
    ["min", query.minStrength, `${STRENGTH_SQL} >= @min`],
    ["max", query.maxStrength, `${STRENGTH_SQL} <= @max`],
  ];
  return fields.filter(([, value]) => value !== undefined).map(([name, value, sql]) => ({
    sql, params: { [name]: value, ...(sql.includes("@now") ? { now } : {}) },
  }));
}

export function pageCondition(match: Matching, query: PageQuery): Condition {
  const terms: Term[] = [
    { sql: "store IN (SELECT value FROM json_each(@stores))", params: { stores: JSON.stringify(match.stores) } },
    { sql: STATES[query.state] },
    ...fieldTerms(query, match.now),
    ...provenanceTerms(match, query),
  ];
  return { sql: terms.map((term) => term.sql).join(" AND "), params: Object.assign({}, ...terms.map((term) => term.params)) };
}
