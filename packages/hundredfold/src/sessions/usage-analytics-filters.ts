import { USAGE_FILTERS, USAGE_NONE, type UsageFilter } from "../shared/usage-analytics-wire.js";

/**
 * The filters of `GET /api/usage/analytics` as SQL, over the columns of whichever table is being read: the ledger,
 * or the sessions the message and session counts come from. Values of one filter are OR-ed and the filters are
 * AND-ed. Every list is passed as one JSON parameter, so no value is ever part of the statement text.
 */

export interface Sql {
  where: string[];
  params: unknown[];
}

/** The column expressions of one table that a filter reads. */
export interface FilterColumns {
  engine: string;
  /** Only the ledger has one: a session's own row says where it runs now, not where its turns ran. */
  account?: string;
  model: string;
  employee: string;
  source: string;
}

/**
 * For sessions: the ones the ledger shows ran on an engine or model count as set to it, and the ones it shows ran on
 * an account count as on it, there being no other way to tell. The ids are collected in
 * advance, one temp table each, so that the session scan only probes them.
 */
export interface RanOn {
  sessionId: string;
  engineTable: string;
  accountTable: string;
  modelTable: string;
}

export interface FilterInput {
  filters: Partial<Record<UsageFilter, string[]>>;
  /** The current org: employee name to department name. */
  departments: ReadonlyMap<string, string>;
}

interface Clause {
  sql: string;
  params: unknown[];
}

interface Context extends FilterInput {
  columns: FilterColumns;
  ranOn?: RanOn;
}

const json = (values: readonly unknown[]): string => JSON.stringify(values);
const inList = (column: string, values: string[]): Clause => ({ sql: `${column} IN (SELECT value FROM json_each(?))`, params: [json(values)] });
const unset = (column: string): Clause => ({ sql: `COALESCE(${column}, '') = ''`, params: [] });
const without = (values: string[]): string[] => values.filter((value) => value !== USAGE_NONE);
const hasNone = (values: string[]): boolean => values.includes(USAGE_NONE);

/**
 * The `+` keeps the planner from driving the session scan off the set (one probe of `sessions` for every id in it, in
 * every slice) when nothing else in the filter says how to read the sessions: an account filter has only this.
 */
const ranOnClause = (ran: RanOn, table: string): Clause => ({ sql: `+${ran.sessionId} IN (SELECT id FROM ${table})`, params: [] });

const alternativesOf: Record<UsageFilter, (values: string[], context: Context) => Clause[]> = {
  engine: (values, { columns, ranOn }) => [inList(columns.engine, values), ...(ranOn ? [ranOnClause(ranOn, ranOn.engineTable)] : [])],
  source: (values, { columns }) => [inList(columns.source, values)],
  account: (values, { columns, ranOn }) => [
    ...(columns.account ? [inList(columns.account, without(values)), ...(hasNone(values) ? [{ sql: `${columns.account} IS NULL`, params: [] }] : [])] : []),
    ...(ranOn ? [ranOnClause(ranOn, ranOn.accountTable)] : []),
  ],
  model: (values, { columns, ranOn }) => {
    return [
      inList(columns.model, without(values)),
      ...(hasNone(values) ? [{ sql: `${columns.model} IS NULL`, params: [] }] : []),
      ...(ranOn ? [ranOnClause(ranOn, ranOn.modelTable)] : []),
    ];
  },
  employee: (values, { columns }) => [inList(columns.employee, without(values)), ...(hasNone(values) ? [unset(columns.employee)] : [])],
  department: (values, { columns, departments }) => {
    const wanted = new Set(without(values));
    const members = [...departments].filter(([, department]) => wanted.has(department)).map(([name]) => name);
    if (!hasNone(values)) return [inList(columns.employee, members)];
    // No department: no employee, or one the org no longer (or never) put in one.
    const placed = [...departments].filter(([, department]) => department !== "").map(([name]) => name);
    const unplaced = inList(columns.employee, placed);
    return [inList(columns.employee, members), unset(columns.employee), { sql: `${columns.employee} NOT IN (SELECT value FROM json_each(?))`, params: unplaced.params }];
  },
};

/** The predicates of the filters in `input` over `columns`, or none when nothing filters. */
export function filterSql(input: FilterInput, columns: FilterColumns, ranOn?: RanOn): Sql {
  const out: Sql = { where: [], params: [] };
  const context: Context = { ...input, columns, ...(ranOn ? { ranOn } : {}) };
  for (const filter of USAGE_FILTERS) {
    const values = input.filters[filter];
    if (!values || values.length === 0) continue;
    const alternatives = alternativesOf[filter](values, context);
    out.where.push(`(${alternatives.map((alternative) => alternative.sql).join(" OR ")})`);
    for (const alternative of alternatives) out.params.push(...alternative.params);
  }
  return out;
}
