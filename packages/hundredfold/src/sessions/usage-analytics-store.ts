import type Database from "better-sqlite3";
import { logger } from "../shared/logger.js";
import {
  MESSAGE_KINDS,
  PROBLEM_KINDS,
  USAGE_MAX_SERIES,
  USAGE_NONE,
  type UsageAccountGroup,
  type UsageActivity,
  type UsageAnalytics,
  type MessageKind,
  type MessageKindCounts,
  type ProblemKind,
  type UsageBucket,
  type UsageBucketSize,
  type UsageComments,
  type UsageFilter,
  type UsageGroup,
  type UsageSpend,
  type UsageTokens,
} from "../shared/usage-analytics-wire.js";
import type { ClaudeAccountInfo } from "../shared/engine-limits-accounts.js";
import { describeUsageAccounts } from "./usage-analytics-accounts.js";
import { filterSql, type FilterColumns, type Sql } from "./usage-analytics-filters.js";
import { createPause, runOneAtATime, type PaceOptions, type Pause } from "./usage-analytics-pace.js";
import { agentSessionSql, usageSourceSql } from "./usage-ledger.js";
import type { UsageBucketPlan } from "./usage-analytics-buckets.js";

/**
 * The queries behind `GET /api/usage/analytics` (docs/design/usage-analytics.md).
 *
 * The gateway's database calls are synchronous, so a slow query stops every session. Hence the shape:
 * - The range is cut into slices of at most a day, kept in a small temp table, and every statement reads a few of
 *   them: one index seek and one scan of exactly its own rows, so no statement is big. The request gives way to the
 *   rest of the gateway between statements (`usage-analytics-pace.ts`).
 * - The ledger is read once per engine, account and model that has turns, from an index led by them (see below), and
 *   its rows feed `totals`, `buckets`, `byEngine`, `byAccount` and `byModel`, so those cannot disagree.
 * - Messages are counted from a partial covering index that holds only the rows counted, so the message table, whose
 *   rows carry the text, is never read. Nothing here selects message content, a title or a session id.
 */

/**
 * Indexes the queries rely on. They are made once, at boot (`shared/db.ts`).
 *
 * `idx_messages_counted` holds the rows the screen counts and nothing else: a message to or from an agent, never
 * progress text (`seq` is set on every streamed row, partial or settled: `insertPartialMessage` requires it),
 * never a tool call and never a block card. It covers the whole count: a seek on `timestamp`, then `role` and
 * `session_id` to count and to filter. `seq`, `tool_call` and `blocks` are in the key too, though always NULL there:
 * SQLite answers from an index alone only when every column the query names is in it, the ones its own predicate
 * fixes included.
 *
 * `idx_turn_usage_engine_account_model_at` holds every column the ledger query reads, led by the engine, account and
 * model, so one seek per bucket reads exactly that login's and model's turns of the bucket, already in order, and
 * nothing is sorted or grouped by text. The employee and source ones let the options be found by hopping from one value to the
 * next; the partial one holds only the turns that have tokens, and answers when the first was recorded. The ledger's own `idx_turn_usage_at` stays for the readers that want a time range alone.
 */
export const CREATE_USAGE_ANALYTICS_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_messages_counted ON messages (timestamp, role, session_id, seq, tool_call, blocks)
  WHERE seq IS NULL AND tool_call IS NULL AND blocks IS NULL AND role IN ('user', 'assistant');
CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions (created_at);
CREATE INDEX IF NOT EXISTS idx_turn_usage_engine_account_model_at ON turn_usage
  (engine, account, model, at_ms, employee, source, turns, duration_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, session_id);
CREATE INDEX IF NOT EXISTS idx_turn_usage_employee_at ON turn_usage (employee, at_ms);
CREATE INDEX IF NOT EXISTS idx_turn_usage_source_at ON turn_usage (source, at_ms);
CREATE INDEX IF NOT EXISTS idx_turn_usage_with_tokens ON turn_usage (at_ms)
  WHERE input_tokens IS NOT NULL OR output_tokens IS NOT NULL OR cache_read_tokens IS NOT NULL OR cache_write_tokens IS NOT NULL
`;

const RETIRED_INDEX = "idx_turn_usage_engine_model_at";

const INDEX_NAMES = [
  "idx_messages_counted", "idx_sessions_created_at", "idx_turn_usage_engine_account_model_at",
  "idx_turn_usage_employee_at", "idx_turn_usage_source_at", "idx_turn_usage_with_tokens",
];

/** Makes the indexes the queries rely on. The first time on a database it logs, because on a large one it takes a while. */
export function ensureUsageAnalyticsIndexes(database: Database.Database): void {
  const have = new Set((database.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map((row) => row.name));
  // The ledger's index before it was led by the account: nothing reads it now, and it costs every write.
  if (have.has(RETIRED_INDEX)) database.exec(`DROP INDEX ${RETIRED_INDEX}`);
  const missing = INDEX_NAMES.filter((name) => !have.has(name));
  if (missing.length === 0) return;
  const started = performance.now();
  logger.info(`Building usage analytics indexes (${missing.join(", ")}): one-off, and slow on a large database`);
  database.exec(CREATE_USAGE_ANALYTICS_INDEXES);
  logger.info(`Built usage analytics indexes in ${Math.round(performance.now() - started)} ms`);
}

export interface UsageAnalyticsQuery {
  from: string;
  to: string;
  timeZone: string;
  bucket: UsageBucketSize;
  buckets: UsageBucketPlan[];
  /** Each filter's values, de-duplicated. A filter that is absent or empty does not filter. */
  filters: Partial<Record<UsageFilter, string[]>>;
  /** The current org: employee name to department name. Departments are resolved through it when the query runs. */
  departments: ReadonlyMap<string, string>;
  /** The Claude logins the current config and roster know, which name the accounts as Limits does. Absent: none, so every account is named by its key. */
  claudeAccounts?: readonly ClaudeAccountInfo[];
}

const SESSION_COLUMNS: FilterColumns = { engine: "s.engine", model: "s.model", employee: "s.employee", source: `(${usageSourceSql("s")})` };
const LEDGER_COLUMNS: FilterColumns = { engine: "tu.engine", account: "tu.account", model: "tu.model", employee: "tu.employee", source: "tu.source" };

const and = (parts: string[]): string => (parts.length > 0 ? ` AND ${parts.join(" AND ")}` : "");
const json = (values: readonly unknown[]): string => JSON.stringify(values);

const tokens = (input: number, output: number, cacheRead: number, cacheWrite: number): UsageTokens => ({
  input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite,
});

interface Spend {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  costed: boolean;
  turns: number;
  turnsWithoutTokens: number;
  activeMs: number;
}

const emptySpend = (): Spend => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, costed: false, turns: 0, turnsWithoutTokens: 0, activeMs: 0 });

function addSpend(into: Spend, row: LedgerRow): void {
  into.input += row.input;
  into.output += row.output;
  into.cacheRead += row.cacheRead;
  into.cacheWrite += row.cacheWrite;
  into.turns += row.turns;
  into.turnsWithoutTokens += row.turnsWithoutTokens;
  into.activeMs += row.activeMs;
  if (row.costed > 0) { into.cost += row.cost; into.costed = true; }
}

const spendOf = (spend: Spend): UsageSpend => ({
  tokens: tokens(spend.input, spend.output, spend.cacheRead, spend.cacheWrite),
  cost: spend.costed ? spend.cost : null,
  turns: spend.turns,
  turnsWithoutTokens: spend.turnsWithoutTokens,
});

interface LedgerRow {
  idx: number;
  turns: number;
  turnsWithoutTokens: number;
  activeMs: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  costed: number;
}

export interface Statement {
  sql: string;
  params: unknown[];
}

/** A slice is at most this long, so no statement over one reads more than a day's rows. */
const SLICE_MS = 86_400_000;
/** How many slices one ledger or session statement reads. */
const CHUNK = 8;
/** How many session rows one scan of the sessions table reads. */
const SESSION_ROWS = 4000;

const SLICES = "usage_slices";
const MATCHING = "usage_matching_sessions";
const RAN_ENGINE = "usage_ran_engine";
const RAN_ACCOUNT = "usage_ran_account";
const RAN_MODEL = "usage_ran_model";
const RAN_ON = { sessionId: "s.id", engineTable: RAN_ENGINE, accountTable: RAN_ACCOUNT, modelTable: RAN_MODEL };

interface Slice {
  bucket: number;
  lo: number;
  hi: number;
}

/** Every bucket cut into pieces of at most a day, in order. */
function slicesOf(plan: UsageBucketPlan[]): Slice[] {
  const slices: Slice[] = [];
  plan.forEach((bucket, index) => {
    // A day a zone skipped is an empty bucket: one empty slice keeps it in step with the plan.
    if (bucket.hi <= bucket.lo) slices.push({ bucket: index, lo: bucket.lo, hi: bucket.lo });
    for (let lo = bucket.lo; lo < bucket.hi; lo += SLICE_MS) slices.push({ bucket: index, lo, hi: Math.min(lo + SLICE_MS, bucket.hi) });
  });
  return slices;
}

/**
 * Temp tables on the connection: the slices, and the sessions the filters let through (the ones that match, with when
 * each was created, and for an engine, account or model filter the ones the ledger shows ran on it). One request at a time uses them, emptied when
 * it is done (`usage-analytics-pace.ts`).
 */
function prepareScratch(database: Database.Database): void {
  database.exec(`
    CREATE TEMP TABLE IF NOT EXISTS ${SLICES} (idx INTEGER PRIMARY KEY, bucket INTEGER NOT NULL, lo INTEGER NOT NULL, hi INTEGER NOT NULL, iso_lo TEXT NOT NULL, iso_hi TEXT NOT NULL);
    CREATE TEMP TABLE IF NOT EXISTS ${MATCHING} (id TEXT PRIMARY KEY, created_ms INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TEMP TABLE IF NOT EXISTS ${RAN_ENGINE} (id TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TEMP TABLE IF NOT EXISTS ${RAN_ACCOUNT} (id TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TEMP TABLE IF NOT EXISTS ${RAN_MODEL} (id TEXT PRIMARY KEY) WITHOUT ROWID;`);
  clearScratch(database);
}

function clearScratch(database: Database.Database): void {
  database.exec(`DELETE FROM ${SLICES}; DELETE FROM ${MATCHING}; DELETE FROM ${RAN_ENGINE}; DELETE FROM ${RAN_ACCOUNT}; DELETE FROM ${RAN_MODEL}`);
}

function fillSlices(database: Database.Database, slices: Slice[]): void {
  const add = database.prepare(`INSERT INTO ${SLICES} VALUES (?, ?, ?, ?, ?, ?)`);
  database.transaction(() => {
    slices.forEach((slice, index) => add.run(index, slice.bucket, slice.lo, slice.hi, new Date(slice.lo).toISOString(), new Date(slice.hi).toISOString()));
  })();
}

/** Turns read per statement when collecting who ran on an engine or model. */
const RAN_ON_TURNS = 2000;
const LATEST_MS = 8_640_000_000_000_000;

/**
 * The statements that collect the sessions a filter's engine, account or model ran on: the one that finds where a page of
 * turns ends, and the one that reads it. Both name the ledger's time index, since the planner otherwise walks every
 * turn of the engine and applies the time bound to each (it picks that index only after an ANALYZE the gateway never runs).
 */
function ranOnStatements(table: string, column: "engine" | "account" | "model", unnamed: boolean): { end: Statement; insert: Statement } {
  return {
    end: { sql: "SELECT at_ms AS at FROM turn_usage INDEXED BY idx_turn_usage_at WHERE at_ms >= ? AND at_ms < ? ORDER BY at_ms LIMIT 1 OFFSET ?", params: [0, 1, 0] },
    insert: {
      sql: `INSERT OR IGNORE INTO ${table} SELECT session_id FROM turn_usage INDEXED BY idx_turn_usage_at WHERE at_ms >= ? AND at_ms < ?
     AND (${column} IN (SELECT value FROM json_each(?))${unnamed ? ` OR ${column} IS NULL` : ""})`,
      params: [0, 1, "[]"],
    },
  };
}

/**
 * The sessions the ledger shows ran on the engine, account or model a filter names, from the range's start on. The ledger is
 * read in pages of a couple of thousand turns in time order, so the work done is the turns after the range's start,
 * not the days since, and a page never grows with the length of the engine's history.
 */
async function fillRanOn(database: Database.Database, target: { table: string; column: "engine" | "account" | "model"; values: string[] }, sinceMs: number, pause: Pause): Promise<void> {
  const { table, column, values } = target;
  const names = values.filter((value) => value !== USAGE_NONE);
  const statements = ranOnStatements(table, column, column !== "engine" && values.includes(USAGE_NONE));
  const pageEnd = database.prepare(statements.end.sql);
  const insert = database.prepare(statements.insert.sql);
  for (let from = sinceMs; from < LATEST_MS; ) {
    const last = pageEnd.get(from, LATEST_MS, RAN_ON_TURNS - 1) as { at: number } | undefined;
    const to = last ? last.at + 1 : LATEST_MS;
    insert.run(from, to, json(names));
    from = to;
    await pause();
  }
}

/** What the session reads filter by: agents' sessions, and every filter given. */
function sessionFilterOf(query: UsageAnalyticsQuery): Sql {
  const filter = filterSql(query, SESSION_COLUMNS, RAN_ON);
  return { where: [agentSessionSql("s"), ...filter.where], params: filter.params };
}

/** The sessions that satisfy every filter, found a few thousand rows at a time. */
async function fillMatching(database: Database.Database, filter: Sql, pause: Pause): Promise<void> {
  const span = database.prepare("SELECT MIN(rowid) AS lo, MAX(rowid) AS hi FROM sessions").get() as { lo: number | null; hi: number | null };
  if (span.lo === null || span.hi === null) return;
  const insert = database.prepare(`INSERT INTO ${MATCHING} SELECT s.id, COALESCE(unixepoch(s.created_at) * 1000, 0) FROM sessions s WHERE s.rowid >= ? AND s.rowid < ? AND ${filter.where.join(" AND ")}`);
  for (let from = span.lo; from <= span.hi; from += SESSION_ROWS) {
    insert.run(from, from + SESSION_ROWS, ...filter.params);
    await pause();
  }
}

/**
 * One engine, account and model's turns per slice. `IS ?` takes the NULL of a turn whose account is not known or
 * whose model was never named.
 * `GROUP BY b.idx` is the slices' own order, so nothing is sorted, and every column is in the index.
 */
function ledgerStatement(query: UsageAnalyticsQuery): string {
  const filter = filterSql(query, LEDGER_COLUMNS);
  return `SELECT b.idx AS idx,
      COALESCE(SUM(tu.turns), 0) AS turns,
      COALESCE(SUM(CASE WHEN tu.input_tokens IS NULL AND tu.output_tokens IS NULL AND tu.cache_read_tokens IS NULL
                         AND tu.cache_write_tokens IS NULL THEN tu.turns ELSE 0 END), 0) AS turnsWithoutTokens,
      COALESCE(SUM(tu.duration_ms), 0) AS activeMs,
      COALESCE(SUM(tu.input_tokens), 0) AS input, COALESCE(SUM(tu.output_tokens), 0) AS output,
      COALESCE(SUM(tu.cache_read_tokens), 0) AS cacheRead, COALESCE(SUM(tu.cache_write_tokens), 0) AS cacheWrite,
      COALESCE(SUM(tu.cost), 0) AS cost, COUNT(tu.cost) AS costed
    FROM ${SLICES} b CROSS JOIN turn_usage tu
    WHERE b.idx >= ? AND b.idx < ? AND tu.engine = ? AND tu.account IS ? AND tu.model IS ? AND tu.at_ms >= b.lo AND tu.at_ms < b.hi${and(filter.where)}
    GROUP BY b.idx`;
}

/** Sessions started per slice, by `created_at`, an ISO-8601 string that sorts as time does. */
function sessionsStatement(filter: Sql): string {
  return `SELECT b.idx AS idx, COUNT(*) AS n
    FROM ${SLICES} b CROSS JOIN sessions s
    WHERE b.idx >= ? AND b.idx < ? AND s.created_at >= b.iso_lo AND s.created_at < b.iso_hi${and(filter.where)}
    GROUP BY b.idx`;
}

/**
 * Messages in one slice, by role. The `seq`, `tool_call`, `blocks` and role terms repeat the index's own predicate,
 * which is what lets SQLite use it. Each message probes the session set once: its session must be in it, and no younger
 * than the message. One that is older than its session was copied there with the chat it was sent in (`duplicateSession`),
 * and is counted there. The `+` keeps that bound from being taken for one on the index.
 */
function messagesStatement(): string {
  return `SELECT COALESCE(SUM(m.role = 'user'), 0) AS toAgents, COALESCE(SUM(m.role = 'assistant'), 0) AS fromAgents
    FROM messages m
    WHERE m.timestamp >= ? AND m.timestamp < ?
      AND m.seq IS NULL AND m.tool_call IS NULL AND m.blocks IS NULL AND m.role IN ('user', 'assistant')
      AND +m.timestamp >= (SELECT created_ms FROM ${MATCHING} WHERE id = m.session_id)`;
}

interface MessageCounts {
  toAgents: number;
  fromAgents: number;
}

/**
 * Message kinds and problems in one slice, from the events the gateway wrote down as they happened (`message-events.ts`).
 * The index holds every column read; each event probes the session set once, so an event of a session the filters leave
 * out, or of a session that is gone, is not counted. The index is named and the `+` keeps the planner from driving off
 * the session set when a filter makes it small, which would scan every event ever written once for each slice.
 */
function eventsStatement(): string {
  return `SELECT e.kind AS kind, COUNT(*) AS n
    FROM message_events e INDEXED BY idx_message_events_at
    WHERE e.at_ms >= ? AND e.at_ms < ? AND +e.session_id IN (SELECT id FROM ${MATCHING})
    GROUP BY e.kind`;
}

/** The employee and department filters of comments' own author. Comments have no engine, model, login or source to filter by. */
const COMMENT_AUTHOR = "CASE WHEN c.author_kind = 'employee' THEN c.author END";
const COMMENT_COLUMNS: FilterColumns = { engine: "NULL", model: "NULL", employee: COMMENT_AUTHOR, source: "NULL" };

/** Todo comments in one slice, by `created_at` (an ISO-8601 string), by an operator or an employee. */
function commentsStatement(query: UsageAnalyticsQuery): Statement {
  const { employee, department } = query.filters;
  const filter = filterSql({ filters: { ...(employee ? { employee } : {}), ...(department ? { department } : {}) }, departments: query.departments }, COMMENT_COLUMNS);
  return {
    sql: `SELECT COALESCE(SUM(c.author_kind = 'operator'), 0) AS byOperator, COALESCE(SUM(c.author_kind = 'employee'), 0) AS byAgents
      FROM work_item_comments c
      WHERE c.created_at >= ? AND c.created_at < ? AND c.deleted_at IS NULL AND c.author_kind IN ('operator', 'employee')${and(filter.where)}`,
    params: filter.params,
  };
}

/**
 * The statements a query runs, with parameters where a sample can stand for them: what the plan tests explain. The
 * ledger's takes slices, an engine, an account and a model, the sessions' slices, the messages' a slice's bounds.
 */
export function usageAnalyticsStatements(query: UsageAnalyticsQuery): { ledger: Statement; sessions: Statement; messages: Statement; events: Statement; comments: Statement; ranOnPage: Statement; ranOnRead: Statement } {
  const first = query.buckets[0]!;
  const sessionFilter = sessionFilterOf(query);
  return {
    ledger: { sql: ledgerStatement(query), params: [0, CHUNK, "claude", null, null, ...filterSql(query, LEDGER_COLUMNS).params] },
    sessions: { sql: sessionsStatement(sessionFilter), params: [0, CHUNK, ...sessionFilter.params] },
    messages: { sql: messagesStatement(), params: [first.lo, first.hi] },
    events: { sql: eventsStatement(), params: [first.lo, first.hi] },
    comments: (() => {
      const statement = commentsStatement(query);
      return { sql: statement.sql, params: [new Date(first.lo).toISOString(), new Date(first.hi).toISOString(), ...statement.params] };
    })(),
    ranOnPage: ranOnStatements(RAN_ENGINE, "engine", false).end,
    ranOnRead: ranOnStatements(RAN_ENGINE, "engine", false).insert,
  };
}

/** One engine, account and model the ledger has turns on. NULL is an account not known, or a model never named. */
interface LedgerGroup {
  engine: string;
  account: string | null;
  model: string | null;
}

/** The two kinds of lookup the ledger's options are found with, over the range `lo`..`hi`. */
function ledgerHops(database: Database.Database, lo: number, hi: number) {
  /** The next value of `column` after `from`, among the rows `within` names: one seek on the index. */
  const hop = (column: string, within: string) => {
    const next = database.prepare(`SELECT MIN(${column}) AS value FROM turn_usage WHERE ${within}${column} > ?`);
    return (given: unknown[], from: string): string | null => (next.get(...given, from) as { value: string | null }).value;
  };
  /** Whether a row of the range matches `where`: one seek and no more. */
  const exists = (where: string) => {
    const found = database.prepare(`SELECT 1 AS found FROM turn_usage WHERE ${where} AND at_ms >= ? AND at_ms < ? LIMIT 1`);
    return (...given: unknown[]): boolean => found.get(...given, lo, hi) !== undefined;
  };
  return { hop, exists };
}

type LedgerHops = ReturnType<typeof ledgerHops>;

/**
 * The accounts an engine has turns on, the one that is not known (NULL) first, then each by name. They are found over the
 * whole ledger, not the range: the index is (engine, account, model, at_ms), so a lookup that skips the model has no time
 * bound and would read a login's whole history. `modelsSeen` seeks each with its range and finds none for a login that
 * has no turns in it.
 */
async function accountsSeen(hops: LedgerHops, engine: string, pause: Pause): Promise<Array<string | null>> {
  const nextAccount = hops.hop("account", "engine = ? AND ");
  const accounts: Array<string | null> = [null];
  for (let account = nextAccount([engine], ""); account !== null; account = nextAccount([engine], account)) {
    accounts.push(account);
    await pause();
  }
  return accounts;
}

/** The models one login has turns on in the range, a model never named (NULL) first. */
async function modelsSeen(hops: LedgerHops, engine: string, account: string | null, pause: Pause): Promise<LedgerGroup[]> {
  const nextModel = hops.hop("model", "engine = ? AND account IS ? AND ");
  const unnamedHere = hops.exists("engine = ? AND account IS ? AND model IS NULL");
  const namedHere = hops.exists("engine = ? AND account IS ? AND model = ?");
  const groups: LedgerGroup[] = unnamedHere(engine, account) ? [{ engine, account, model: null }] : [];
  for (let model = nextModel([engine, account], ""); model !== null; model = nextModel([engine, account], model)) {
    if (namedHere(engine, account, model)) groups.push({ engine, account, model });
    await pause();
  }
  return groups;
}

/** Every engine, account and model the ledger has turns on in the range, a model never named included. */
async function groupsSeen(hops: LedgerHops, pause: Pause): Promise<LedgerGroup[]> {
  const groups: LedgerGroup[] = [];
  const nextEngine = hops.hop("engine", "");
  for (let engine = nextEngine([], ""); engine !== null; engine = nextEngine([], engine)) {
    for (const account of await accountsSeen(hops, engine, pause)) groups.push(...await modelsSeen(hops, engine, account, pause));
  }
  return groups;
}

/**
 * What the ledger has in the range: its engines, accounts and models, employees and sources. Each is found by hopping an
 * index from one distinct value to the next, a few seeks however long the ledger is, never by reading its rows.
 */
async function ledgerSeen(database: Database.Database, lo: number, hi: number, pause: Pause): Promise<{
  groups: LedgerGroup[];
  employees: Array<string | null>;
  sources: string[];
}> {
  const hops = ledgerHops(database, lo, hi);
  const values = async (column: "employee" | "source"): Promise<string[]> => {
    const next = hops.hop(column, "");
    const here = hops.exists(`${column} = ?`);
    const found: string[] = [];
    for (let value = next([], ""); value !== null; value = next([], value)) {
      if (here(value)) found.push(value);
      await pause();
    }
    return found;
  };

  const groups = await groupsSeen(hops, pause);
  const noEmployee = hops.exists("employee IS NULL")() || hops.exists("employee = ''")();
  return { groups, employees: [...(await values("employee")), ...(noEmployee ? [null] : [])], sources: await values("source") };
}

/**
 * When the oldest token count was recorded: the first row of the partial index that holds only turns with tokens.
 * The predicate repeats the index's, which is what lets SQLite use it.
 */
const HAS_TOKENS = "input_tokens IS NOT NULL OR output_tokens IS NOT NULL OR cache_read_tokens IS NOT NULL OR cache_write_tokens IS NOT NULL";

function readTokensSince(database: Database.Database): string | null {
  const row = database.prepare(`SELECT at_ms AS at FROM turn_usage WHERE ${HAS_TOKENS} ORDER BY at_ms LIMIT 1`).get() as { at: number } | undefined;
  return row ? new Date(row.at).toISOString() : null;
}

const NONE_LAST = (a: string, b: string): number => (a === USAGE_NONE ? 1 : b === USAGE_NONE ? -1 : a < b ? -1 : a > b ? 1 : 0);
const sorted = (values: Set<string>): string[] => [...values].sort(NONE_LAST);

type Seen = Record<"engine" | "account" | "model" | "employee" | "source", Set<string>>;

/** The values of the sessions that started in the range, a few slices at a time. A session that names no model says nothing about the models. */
async function sessionsStartedSeen(database: Database.Database, slices: number, into: Seen, pause: Pause): Promise<void> {
  const started = database.prepare(
    `SELECT DISTINCT s.engine AS engine, s.model AS model, s.employee AS employee, ${usageSourceSql("s")} AS source
     FROM ${SLICES} b CROSS JOIN sessions s WHERE b.idx >= ? AND b.idx < ? AND s.created_at >= b.iso_lo AND s.created_at < b.iso_hi AND ${agentSessionSql("s")}`,
  );
  for (let from = 0; from < slices; from += CHUNK) {
    for (const session of started.all(from, from + CHUNK) as Array<{ engine: string; model: string | null; employee: string | null; source: string }>) {
      into.engine.add(session.engine);
      if (session.model) into.model.add(session.model);
      into.employee.add(session.employee ? session.employee : USAGE_NONE);
      into.source.add(session.source);
    }
    await pause();
  }
}

/** Every value each filter can be set to, seen in the range by the ledger or by a session started in it. */
async function readOptions(database: Database.Database, query: UsageAnalyticsQuery, seen: Awaited<ReturnType<typeof ledgerSeen>>, slices: number, pause: Pause): Promise<Record<UsageFilter, string[]>> {
  const values: Seen = { engine: new Set(), account: new Set(), model: new Set(), employee: new Set(), source: new Set() };
  for (const group of seen.groups) {
    values.engine.add(group.engine);
    values.account.add(group.account ?? USAGE_NONE);
    values.model.add(group.model ?? USAGE_NONE);
  }
  for (const employee of seen.employees) values.employee.add(employee ? employee : USAGE_NONE);
  for (const source of seen.sources) values.source.add(source);
  await sessionsStartedSeen(database, slices, values, pause);

  const departments = new Set<string>();
  for (const employee of values.employee) departments.add((employee === USAGE_NONE ? undefined : query.departments.get(employee)) || USAGE_NONE);
  return {
    engine: sorted(values.engine),
    account: sorted(values.account),
    model: sorted(values.model),
    employee: sorted(values.employee),
    department: sorted(departments),
    source: sorted(values.source),
  };
}

const tokensOf = (spend: Spend): UsageTokens => tokens(spend.input, spend.output, spend.cacheRead, spend.cacheWrite);

interface Ranked {
  spend: Spend;
  key: string;
  engine?: string;
}

const bySize = (a: Ranked, b: Ranked): number =>
  (tokensOf(b.spend).total - tokensOf(a.spend).total)
  || b.spend.turns - a.spend.turns
  || (a.engine ?? "").localeCompare(b.engine ?? "")
  || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** A group's figures, and the same figures in each bucket (`undefined`: none there). */
interface Tally {
  spend: Spend;
  perBucket: Array<Spend | undefined>;
}

/** An account's tally and what it spent on each model, which are the same rows. */
interface AccountTally extends Tally {
  engine: string;
  key: string;
  models: Map<string, Spend>;
}

const newTally = (buckets: number): Tally => ({ spend: emptySpend(), perBucket: new Array<Spend | undefined>(buckets).fill(undefined) });

/** `perBucket` for the first `USAGE_MAX_SERIES` of a ranking, whose tokens are in each of the query's buckets. */
function seriesOf(tally: Tally, rank: number): UsageTokens[] | null {
  return rank < USAGE_MAX_SERIES ? tally.perBucket.map((spend) => tokensOf(spend ?? emptySpend())) : null;
}

function grouped(tallies: Map<string, Tally>): UsageGroup[] {
  return [...tallies].map(([key, tally]) => ({ key, spend: tally.spend, tally })).sort(bySize)
    .map(({ key, spend, tally }, rank) => ({ key, ...spendOf(spend), perBucket: seriesOf(tally, rank) }));
}

/** Every login, largest first, each with what it spent on each model. */
function groupedAccounts(tallies: Map<string, AccountTally>): UsageAccountGroup[] {
  return [...tallies.values()].sort(bySize).map((tally, rank) => ({
    key: tally.key,
    engine: tally.engine,
    ...spendOf(tally.spend),
    perBucket: seriesOf(tally, rank),
    byModel: [...tally.models].map(([key, spend]) => ({ key, spend })).sort(bySize).map(({ key, spend }) => ({ key, ...spendOf(spend) })),
  }));
}

interface Spends {
  perBucket: Spend[];
  total: Spend;
  engines: Map<string, Tally>;
  models: Map<string, Tally>;
  accounts: Map<string, AccountTally>;
  sessions: Map<number, number>;
  messages: MessageCounts[];
  /** Per bucket: the kinds, the messages from before kinds were recorded, the problems and the comments. */
  kinds: MessageKindCounts[];
  problems: Array<Record<ProblemKind, number>>;
  comments: UsageComments[];
}

const emptyKinds = (): MessageKindCounts => ({ operatorToAgent: 0, agentToOperator: 0, agentToAgent: 0, systemToAgent: 0, unrecorded: 0 });
const emptyProblems = (): Record<ProblemKind, number> => ({ notDelivered: 0, turnError: 0, limitStop: 0 });

const tallyOf = (tallies: Map<string, Tally>, key: string, buckets: number): Tally => tallies.get(key) ?? tallies.set(key, newTally(buckets)).get(key)!;

function accountTallyOf(accounts: Map<string, AccountTally>, group: LedgerGroup, buckets: number): AccountTally {
  const key = group.account ?? USAGE_NONE;
  const id = `${group.engine}\u0000${key}`;
  return accounts.get(id) ?? accounts.set(id, { ...newTally(buckets), engine: group.engine, key, models: new Map() }).get(id)!;
}

/** Fills the scratch tables: the slices, and the sessions that match or ran on an engine or model. */
async function fillScratch(database: Database.Database, query: UsageAnalyticsQuery, slices: Slice[], pause: Pause): Promise<void> {
  fillSlices(database, slices);
  const sinceMs = query.buckets[0]!.lo;
  const { engine, account, model } = query.filters;
  if (engine?.length) await fillRanOn(database, { table: RAN_ENGINE, column: "engine", values: engine }, sinceMs, pause);
  if (account?.length) await fillRanOn(database, { table: RAN_ACCOUNT, column: "account", values: account }, sinceMs, pause);
  if (model?.length) await fillRanOn(database, { table: RAN_MODEL, column: "model", values: model }, sinceMs, pause);
  await fillMatching(database, sessionFilterOf(query), pause);
}

/** What every read of the figures shares. */
interface Reading {
  database: Database.Database;
  query: UsageAnalyticsQuery;
  slices: Slice[];
  pause: Pause;
}

/** Adds the rows of one engine, account and model to every figure that sums them, so none can disagree with another. */
function addRows(figures: Spends, slices: Slice[], group: LedgerGroup, rows: LedgerRow[]): void {
  if (rows.length === 0) return; // The filters let none of this login's turns on the model, in these slices, through.
  const buckets = figures.perBucket.length;
  const model = group.model ?? USAGE_NONE;
  const account = accountTallyOf(figures.accounts, group, buckets);
  const tallies = [tallyOf(figures.engines, group.engine, buckets), tallyOf(figures.models, model, buckets), account];
  const accountModel = account.models.get(model) ?? account.models.set(model, emptySpend()).get(model)!;
  for (const row of rows) {
    const bucket = slices[row.idx]!.bucket;
    addSpend(figures.perBucket[bucket]!, row);
    addSpend(figures.total, row);
    addSpend(accountModel, row);
    for (const tally of tallies) {
      addSpend(tally.spend, row);
      addSpend(tally.perBucket[bucket] ?? (tally.perBucket[bucket] = emptySpend()), row);
    }
  }
}

/** The ledger rows of every engine, account and model, a few slices at a time. */
async function readLedgerFigures(reading: Reading, seen: Awaited<ReturnType<typeof ledgerSeen>>, figures: Spends): Promise<void> {
  const { database, query, slices, pause } = reading;
  const ledger = database.prepare(ledgerStatement(query));
  const ledgerFilter = filterSql(query, LEDGER_COLUMNS).params;
  for (const group of seen.groups) {
    for (let from = 0; from < slices.length; from += CHUNK) {
      addRows(figures, slices, group, ledger.all(from, from + CHUNK, group.engine, group.account, group.model, ...ledgerFilter) as LedgerRow[]);
      await pause();
    }
  }
}

/** Sessions started per bucket, a few slices at a time. */
async function readSessionFigures(reading: Reading, filter: Sql, figures: Spends): Promise<void> {
  const { database, slices, pause } = reading;
  const started = database.prepare(sessionsStatement(filter));
  for (let from = 0; from < slices.length; from += CHUNK) {
    for (const row of started.all(from, from + CHUNK, ...filter.params) as Array<{ idx: number; n: number }>) {
      const bucket = slices[row.idx]!.bucket;
      figures.sessions.set(bucket, (figures.sessions.get(bucket) ?? 0) + row.n);
    }
    await pause();
  }
}

/**
 * Messages per bucket, a slice at a time. The ones sent before kinds were recorded (`since`, or all of them when
 * the ledger is empty) are the `unrecorded` figure: the same rows as `messages`, cut at `since`, so the two always agree.
 */
async function readMessageFigures(reading: Reading, since: number | null, figures: Spends): Promise<void> {
  const count = reading.database.prepare(messagesStatement());
  for (const slice of reading.slices) {
    const counted = count.get(slice.lo, slice.hi) as MessageCounts;
    figures.messages[slice.bucket]!.toAgents += counted.toAgents;
    figures.messages[slice.bucket]!.fromAgents += counted.fromAgents;
    const cut = since === null ? slice.hi : Math.min(slice.hi, since);
    if (cut >= slice.hi) figures.kinds[slice.bucket]!.unrecorded += counted.toAgents + counted.fromAgents;
    else if (cut > slice.lo) {
      const before = count.get(slice.lo, cut) as MessageCounts;
      figures.kinds[slice.bucket]!.unrecorded += before.toAgents + before.fromAgents;
    }
    await reading.pause();
  }
}

const isMessageKind = (kind: string): kind is MessageKind => (MESSAGE_KINDS as readonly string[]).includes(kind);
const isProblemKind = (kind: string): kind is ProblemKind => (PROBLEM_KINDS as readonly string[]).includes(kind);

/** Message kinds and problems per bucket, a slice at a time. */
async function readEventFigures(reading: Reading, figures: Spends): Promise<void> {
  const count = reading.database.prepare(eventsStatement());
  for (const slice of reading.slices) {
    for (const row of count.all(slice.lo, slice.hi) as Array<{ kind: string; n: number }>) {
      if (isMessageKind(row.kind)) figures.kinds[slice.bucket]![row.kind] += row.n;
      else if (isProblemKind(row.kind)) figures.problems[slice.bucket]![row.kind] += row.n;
    }
    await reading.pause();
  }
}

/** Todo comments per bucket, a slice at a time. */
async function readCommentFigures(reading: Reading, figures: Spends): Promise<void> {
  const statement = commentsStatement(reading.query);
  const count = reading.database.prepare(statement.sql);
  for (const slice of reading.slices) {
    const counted = count.get(new Date(slice.lo).toISOString(), new Date(slice.hi).toISOString(), ...statement.params) as UsageComments;
    figures.comments[slice.bucket]!.byOperator += counted.byOperator;
    figures.comments[slice.bucket]!.byAgents += counted.byAgents;
    await reading.pause();
  }
}

/** The ledger, session and message figures: each statement reads a few slices, and the request gives way between them. */
async function readFigures(reading: Reading, seen: Awaited<ReturnType<typeof ledgerSeen>>, since: number | null): Promise<Spends> {
  const buckets = reading.query.buckets;
  const figures: Spends = {
    perBucket: buckets.map(() => emptySpend()), total: emptySpend(), engines: new Map(), models: new Map(), accounts: new Map(), sessions: new Map(),
    messages: buckets.map(() => ({ toAgents: 0, fromAgents: 0 })),
    kinds: buckets.map(emptyKinds), problems: buckets.map(emptyProblems), comments: buckets.map(() => ({ byOperator: 0, byAgents: 0 })),
  };
  await readLedgerFigures(reading, seen, figures);
  await readSessionFigures(reading, sessionFilterOf(reading.query), figures);
  await readMessageFigures(reading, since, figures);
  await readEventFigures(reading, figures);
  await readCommentFigures(reading, figures);
  return figures;
}

/** When kinds and problems began to be written down, in epoch milliseconds, or null when the ledger is empty. */
function readMessageKindsSince(database: Database.Database): number | null {
  const row = database.prepare("SELECT MIN(at_ms) AS at FROM message_events").get() as { at: number | null };
  return row.at;
}

/** Every account the ledger has in the range (`USAGE_NONE` aside), whatever the filters say: those answered and those only offered. */
function accountKeys(seen: Awaited<ReturnType<typeof ledgerSeen>>): Array<{ engine: string; key: string }> {
  const keys = new Map<string, { engine: string; key: string }>();
  for (const { engine, account } of seen.groups) if (account !== null) keys.set(`${engine}\u0000${account}`, { engine, key: account });
  return [...keys.values()].sort((a, b) => NONE_LAST(a.key, b.key) || a.engine.localeCompare(b.engine));
}

const sum = <T>(items: T[], pick: (item: T) => number): number => items.reduce((total, item) => total + pick(item), 0);

function assemble(
  query: UsageAnalyticsQuery, figures: Spends, since: { tokens: string | null; kinds: number | null }, options: Record<UsageFilter, string[]>, seen: Awaited<ReturnType<typeof ledgerSeen>>,
): UsageAnalytics {
  const buckets: UsageBucket[] = query.buckets.map((bucket, index) => ({
    start: bucket.start,
    end: bucket.end,
    ...spendOf(figures.perBucket[index]!),
    sessions: figures.sessions.get(index) ?? 0,
    activeMs: figures.perBucket[index]!.activeMs,
    messages: { toAgents: figures.messages[index]!.toAgents, fromAgents: figures.messages[index]!.fromAgents },
    messageKinds: { ...figures.kinds[index]! },
    problems: { ...figures.problems[index]! },
    comments: { ...figures.comments[index]! },
  }));
  const activity: UsageActivity = {
    sessions: sum(buckets, (bucket) => bucket.sessions),
    activeMs: figures.total.activeMs,
    messages: { toAgents: sum(buckets, (bucket) => bucket.messages.toAgents), fromAgents: sum(buckets, (bucket) => bucket.messages.fromAgents) },
    messageKinds: {
      operatorToAgent: sum(buckets, (bucket) => bucket.messageKinds.operatorToAgent),
      agentToOperator: sum(buckets, (bucket) => bucket.messageKinds.agentToOperator),
      agentToAgent: sum(buckets, (bucket) => bucket.messageKinds.agentToAgent),
      systemToAgent: sum(buckets, (bucket) => bucket.messageKinds.systemToAgent),
      unrecorded: sum(buckets, (bucket) => bucket.messageKinds.unrecorded),
    },
    problems: {
      notDelivered: sum(buckets, (bucket) => bucket.problems.notDelivered),
      turnError: sum(buckets, (bucket) => bucket.problems.turnError),
      limitStop: sum(buckets, (bucket) => bucket.problems.limitStop),
    },
    comments: { byOperator: sum(buckets, (bucket) => bucket.comments.byOperator), byAgents: sum(buckets, (bucket) => bucket.comments.byAgents) },
  };
  return {
    range: { from: query.from, to: query.to, timeZone: query.timeZone, bucket: query.bucket },
    tokensSince: since.tokens,
    messageKindsSince: since.kinds === null ? null : new Date(since.kinds).toISOString(),
    totals: { ...spendOf(figures.total), ...activity },
    buckets,
    byEngine: grouped(figures.engines),
    byModel: grouped(figures.models),
    byAccount: groupedAccounts(figures.accounts),
    accounts: describeUsageAccounts(accountKeys(seen), query.claudeAccounts ?? []),
    options,
  };
}

/**
 * Answers `UsageAnalytics` for the query, one request at a time and giving way to the rest of the gateway between
 * statements. Rejects with `UsageAnalyticsCancelled` when `cancelled()` turns true before it is done. See the module
 * comment for how the figures are kept in step: every figure is summed from the ledger rows read, so they reconcile
 * even when turns are recorded while the request is paused.
 */
export function readUsageAnalytics(database: Database.Database, query: UsageAnalyticsQuery, pace: PaceOptions = {}): Promise<UsageAnalytics> {
  return runOneAtATime(async () => {
    const pause = createPause(pace);
    const slices = slicesOf(query.buckets);
    const lo = query.buckets[0]!.lo;
    const hi = query.buckets[query.buckets.length - 1]!.hi;
    prepareScratch(database);
    try {
      await fillScratch(database, query, slices, pause);
      const seen = await ledgerSeen(database, lo, hi, pause);
      const kindsSince = readMessageKindsSince(database);
      const figures = await readFigures({ database, query, slices, pause }, seen, kindsSince);
      const options = await readOptions(database, query, seen, slices.length, pause);
      return assemble(query, figures, { tokens: readTokensSince(database), kinds: kindsSince }, options, seen);
    } finally {
      clearScratch(database);
    }
  }, pace.cancelled);
}
