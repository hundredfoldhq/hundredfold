import type Database from "better-sqlite3";
import {
    USAGE_NONE,
  type UsageActivity,
  type UsageAnalytics,
  type UsageBucket,
  type UsageBucketSize,
  type UsageFilter,
  type UsageGroup,
  type UsageSpend,
  type UsageTokens,
} from "../shared/usage-analytics-wire.js";
import { filterSql, type FilterColumns, type Sql } from "./usage-analytics-filters.js";
import { usageSourceSql } from "./usage-ledger.js";
import type { UsageBucketPlan } from "./usage-analytics-buckets.js";

/**
 * The queries behind `GET /api/usage/analytics` (docs/design/usage-analytics.md).
 *
 * The gateway's database calls are synchronous, so a slow query here stops every session. Hence the shape:
 * - The buckets are a small temp table, the outer loop of every query, so each bucket is one index seek and one scan
 *   of exactly its own rows, and a `GROUP BY` on its index streams instead of sorting.
 * - The ledger is read once per engine and model that has turns, from an index led by them (see below), and its rows
 *   feed `totals`, `buckets`, `byEngine` and `byModel`, so those cannot disagree.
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
 * `idx_turn_usage_engine_model_at` holds every column the ledger query reads, led by the engine and model, so one
 * seek per bucket reads exactly that engine's and model's turns of the bucket, already in order, and nothing is
 * sorted or grouped by text. The employee and source ones let the options be found by hopping from one value to the
 * next; the partial one holds only the turns that have tokens, and answers when the first was recorded. The ledger's own `idx_turn_usage_at` stays for the readers that want a time range alone.
 */
export const CREATE_USAGE_ANALYTICS_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_messages_counted ON messages (timestamp, role, session_id, seq, tool_call, blocks)
  WHERE seq IS NULL AND tool_call IS NULL AND blocks IS NULL AND role IN ('user', 'assistant');
CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions (created_at);
CREATE INDEX IF NOT EXISTS idx_turn_usage_engine_model_at ON turn_usage
  (engine, model, at_ms, employee, source, turns, duration_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, session_id);
CREATE INDEX IF NOT EXISTS idx_turn_usage_employee_at ON turn_usage (employee, at_ms);
CREATE INDEX IF NOT EXISTS idx_turn_usage_source_at ON turn_usage (source, at_ms);
CREATE INDEX IF NOT EXISTS idx_turn_usage_with_tokens ON turn_usage (at_ms)
  WHERE input_tokens IS NOT NULL OR output_tokens IS NOT NULL OR cache_read_tokens IS NOT NULL OR cache_write_tokens IS NOT NULL
`;

export function ensureUsageAnalyticsIndexes(database: Database.Database): void {
  database.exec(CREATE_USAGE_ANALYTICS_INDEXES);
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
}

const SESSION_COLUMNS: FilterColumns = { engine: "s.engine", model: "s.model", employee: "s.employee", source: `(${usageSourceSql("s")})` };
const LEDGER_COLUMNS: FilterColumns = { engine: "tu.engine", model: "tu.model", employee: "tu.employee", source: "tu.source" };

const and = (parts: string[]): string => (parts.length > 0 ? ` AND ${parts.join(" AND ")}` : "");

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

const BUCKETS = "usage_buckets";
/** The sessions a filter lets through, for the message count to probe. */
const MATCHING_SESSIONS = "usage_matching_sessions";

/**
 * The buckets as a temp table keyed by position, and the sessions that match the filters (when there are any).
 * Both live on the connection only while one query runs: the database calls are synchronous, so nothing else sees
 * them, and both are emptied afterwards.
 */
function withScratch<T>(database: Database.Database, query: UsageAnalyticsQuery, matching: Sql | undefined, run: () => T): T {
  database.exec(`
    CREATE TEMP TABLE IF NOT EXISTS ${BUCKETS} (idx INTEGER PRIMARY KEY, lo INTEGER NOT NULL, hi INTEGER NOT NULL, iso_lo TEXT NOT NULL, iso_hi TEXT NOT NULL);
    CREATE TEMP TABLE IF NOT EXISTS ${MATCHING_SESSIONS} (id TEXT PRIMARY KEY) WITHOUT ROWID;
    DELETE FROM ${BUCKETS}; DELETE FROM ${MATCHING_SESSIONS}`);
  try {
    const add = database.prepare(`INSERT INTO ${BUCKETS} VALUES (?, ?, ?, ?, ?)`);
    query.buckets.forEach((bucket, index) => add.run(index, bucket.lo, bucket.hi, new Date(bucket.lo).toISOString(), new Date(bucket.hi).toISOString()));
    if (matching) database.prepare(`INSERT INTO ${MATCHING_SESSIONS} SELECT s.id FROM sessions s WHERE ${matching.where.join(" AND ")}`).run(...matching.params);
    return run();
  } finally {
    database.exec(`DELETE FROM ${BUCKETS}; DELETE FROM ${MATCHING_SESSIONS}`);
  }
}

/**
 * One engine and model's turns per bucket. `tu.model IS ?` takes the NULL of a turn whose model was never named.
 * `GROUP BY b.idx` is the buckets' own order, so nothing is sorted, and every column is in the index.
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
    FROM ${BUCKETS} b CROSS JOIN turn_usage tu
    WHERE tu.engine = ? AND tu.model IS ? AND tu.at_ms >= b.lo AND tu.at_ms < b.hi${and(filter.where)}
    GROUP BY b.idx`;
}

/** Sessions started per bucket, by `created_at`, an ISO-8601 string that sorts as time does. */
function sessionsStatement(filter: Sql): string {
  return `SELECT b.idx AS idx, COUNT(*) AS n
    FROM ${BUCKETS} b CROSS JOIN sessions s
    WHERE s.created_at >= b.iso_lo AND s.created_at < b.iso_hi${and(filter.where)}
    GROUP BY b.idx`;
}

/**
 * Messages in one bucket, by role. The `seq`, `tool_call`, `blocks` and role terms repeat the index's own predicate,
 * which is what lets SQLite use it. With filters, the `+` keeps SQLite from walking the session set instead, a range
 * seek per session per bucket, and has it probe the set once per counted message.
 */
function messagesStatement(filtered: boolean): string {
  return `SELECT COALESCE(SUM(m.role = 'user'), 0) AS toAgents, COALESCE(SUM(m.role = 'assistant'), 0) AS fromAgents
    FROM messages m
    WHERE m.timestamp >= ? AND m.timestamp < ?
      AND m.seq IS NULL AND m.tool_call IS NULL AND m.blocks IS NULL AND m.role IN ('user', 'assistant')${filtered ? ` AND +m.session_id IN (SELECT id FROM ${MATCHING_SESSIONS})` : ""}`;
}

interface MessageCounts {
  toAgents: number;
  fromAgents: number;
}

/**
 * The statements a query runs, with parameters where a sample can stand for them: what the plan tests explain. The
 * ledger's takes an engine and a model, the messages' a bucket's bounds.
 */
export function usageAnalyticsStatements(query: UsageAnalyticsQuery): { ledger: Statement; sessions: Statement; messages: Statement } {
  const first = query.buckets[0]!;
  const sessionFilter = filterSql(query, SESSION_COLUMNS, { sinceMs: first.lo, sessionId: "s.id" });
  return {
    ledger: { sql: ledgerStatement(query), params: ["claude", null, ...filterSql(query, LEDGER_COLUMNS).params] },
    sessions: { sql: sessionsStatement(sessionFilter), params: sessionFilter.params },
    messages: { sql: messagesStatement(sessionFilter.where.length > 0), params: [first.lo, first.hi] },
  };
}

/**
 * What the ledger has in the range: its engines and models, employees and sources. Each is found by hopping an
 * index from one distinct value to the next, a few seeks however long the ledger is, never by reading its rows.
 */
function ledgerSeen(database: Database.Database, lo: number, hi: number): {
  groups: Array<{ engine: string; model: string | null }>;
  employees: Array<string | null>;
  sources: string[];
} {
  const hop = (column: string, within: string) => {
    const next = database.prepare(`SELECT MIN(${column}) AS value FROM turn_usage WHERE ${within}${column} > ?`);
    return (given: unknown[], from: string): string | null => (next.get(...given, from) as { value: string | null }).value;
  };
  const exists = (where: string) => {
    const found = database.prepare(`SELECT 1 AS found FROM turn_usage WHERE ${where} AND at_ms >= ? AND at_ms < ? LIMIT 1`);
    return (...given: unknown[]): boolean => found.get(...given, lo, hi) !== undefined;
  };
  const values = (column: "employee" | "source"): string[] => {
    const next = hop(column, "");
    const here = exists(`${column} = ?`);
    const found: string[] = [];
    for (let value = next([], ""); value !== null; value = next([], value)) if (here(value)) found.push(value);
    return found;
  };

  const groups: Array<{ engine: string; model: string | null }> = [];
  const nextEngine = hop("engine", "");
  const nextModel = hop("model", "engine = ? AND ");
  const unnamedHere = exists("engine = ? AND model IS NULL");
  const namedHere = exists("engine = ? AND model = ?");
  for (let engine = nextEngine([], ""); engine !== null; engine = nextEngine([], engine)) {
    if (unnamedHere(engine)) groups.push({ engine, model: null });
    for (let model = nextModel([engine], ""); model !== null; model = nextModel([engine], model)) if (namedHere(engine, model)) groups.push({ engine, model });
  }
  const noEmployee = exists("employee IS NULL")() || exists("employee = ''")();
  return { groups, employees: [...values("employee"), ...(noEmployee ? [null] : [])], sources: values("source") };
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

/** The values of the sessions that started in the range. A session that names no model says nothing about the models. */
function sessionsStartedSeen(database: Database.Database, range: { isoLo: string; isoHi: string }, into: Record<"engine" | "model" | "employee" | "source", Set<string>>): void {
  const started = database.prepare(
    `SELECT DISTINCT s.engine AS engine, s.model AS model, s.employee AS employee, ${usageSourceSql("s")} AS source
     FROM sessions s WHERE s.created_at >= ? AND s.created_at < ?`,
  ).all(range.isoLo, range.isoHi) as Array<{ engine: string; model: string | null; employee: string | null; source: string }>;
  for (const session of started) {
    into.engine.add(session.engine);
    if (session.model) into.model.add(session.model);
    into.employee.add(session.employee ? session.employee : USAGE_NONE);
    into.source.add(session.source);
  }
}

/** Every value each filter can be set to, seen in the range by the ledger or by a session started in it. */
function readOptions(
  database: Database.Database,
  query: UsageAnalyticsQuery,
  seen: ReturnType<typeof ledgerSeen>,
  range: { isoLo: string; isoHi: string },
): Record<UsageFilter, string[]> {
  const values = { engine: new Set<string>(), model: new Set<string>(), employee: new Set<string>(), source: new Set<string>() };
  for (const group of seen.groups) {
    values.engine.add(group.engine);
    values.model.add(group.model ?? USAGE_NONE);
  }
  for (const employee of seen.employees) values.employee.add(employee ? employee : USAGE_NONE);
  for (const source of seen.sources) values.source.add(source);
  sessionsStartedSeen(database, range, values);

  const departments = new Set<string>();
  for (const employee of values.employee) departments.add((employee === USAGE_NONE ? undefined : query.departments.get(employee)) || USAGE_NONE);
  return {
    engine: sorted(values.engine),
    model: sorted(values.model),
    employee: sorted(values.employee),
    department: sorted(departments),
    source: sorted(values.source),
  };
}

const bySize = (a: { spend: Spend; key: string }, b: { spend: Spend; key: string }): number =>
  (tokens(b.spend.input, b.spend.output, b.spend.cacheRead, b.spend.cacheWrite).total
    - tokens(a.spend.input, a.spend.output, a.spend.cacheRead, a.spend.cacheWrite).total)
  || b.spend.turns - a.spend.turns
  || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function grouped(spends: Map<string, Spend>): UsageGroup[] {
  return [...spends].map(([key, spend]) => ({ key, spend })).sort(bySize).map(({ key, spend }) => ({ key, ...spendOf(spend) }));
}

interface Spends {
  perBucket: Spend[];
  total: Spend;
  engines: Map<string, Spend>;
  models: Map<string, Spend>;
  sessions: Map<number, number>;
  messages: MessageCounts[];
}

const entryOf = (spends: Map<string, Spend>, key: string): Spend => spends.get(key) ?? spends.set(key, emptySpend()).get(key)!;

/** The ledger, session and message figures, read while the scratch tables hold the buckets and matching sessions. */
function readFigures(database: Database.Database, query: UsageAnalyticsQuery, seen: ReturnType<typeof ledgerSeen>): Spends {
  const plan = query.buckets;
  const lo = plan[0]!.lo;
  const sessionFilter = filterSql(query, SESSION_COLUMNS, { sinceMs: lo, sessionId: "s.id" });
  const filtered = sessionFilter.where.length > 0;
  const figures: Spends = { perBucket: plan.map(() => emptySpend()), total: emptySpend(), engines: new Map(), models: new Map(), sessions: new Map(), messages: [] };

  withScratch(database, query, filtered ? sessionFilter : undefined, () => {
    const ledger = database.prepare(ledgerStatement(query));
    const ledgerFilter = filterSql(query, LEDGER_COLUMNS).params;
    for (const group of seen.groups) {
      const rows = ledger.all(group.engine, group.model, ...ledgerFilter) as LedgerRow[];
      if (rows.length === 0) continue; // The filters let none of this engine and model's turns through.
      const engine = entryOf(figures.engines, group.engine);
      const model = entryOf(figures.models, group.model ?? USAGE_NONE);
      for (const row of rows) {
        for (const spend of [figures.perBucket[row.idx]!, figures.total, engine, model]) addSpend(spend, row);
      }
    }
    for (const row of database.prepare(sessionsStatement(sessionFilter)).all(...sessionFilter.params) as Array<{ idx: number; n: number }>) {
      figures.sessions.set(row.idx, row.n);
    }
    const count = database.prepare(messagesStatement(filtered));
    figures.messages = plan.map((bucket) => count.get(bucket.lo, bucket.hi) as MessageCounts);
  });
  return figures;
}

const sum = <T>(items: T[], pick: (item: T) => number): number => items.reduce((total, item) => total + pick(item), 0);

/** Answers `UsageAnalytics` for the query. See the module comment for how the figures are kept in step. */
export function readUsageAnalytics(database: Database.Database, query: UsageAnalyticsQuery): UsageAnalytics {
  const plan = query.buckets;
  const lo = plan[0]!.lo;
  const hi = plan[plan.length - 1]!.hi;
  const seen = ledgerSeen(database, lo, hi);
  const figures = readFigures(database, query, seen);

  const buckets: UsageBucket[] = plan.map((bucket, index) => ({
    start: bucket.start,
    end: bucket.end,
    ...spendOf(figures.perBucket[index]!),
    sessions: figures.sessions.get(index) ?? 0,
    activeMs: figures.perBucket[index]!.activeMs,
    messages: { toAgents: figures.messages[index]!.toAgents, fromAgents: figures.messages[index]!.fromAgents },
  }));
  const activity: UsageActivity = {
    sessions: sum(buckets, (bucket) => bucket.sessions),
    activeMs: figures.total.activeMs,
    messages: { toAgents: sum(buckets, (bucket) => bucket.messages.toAgents), fromAgents: sum(buckets, (bucket) => bucket.messages.fromAgents) },
  };
  return {
    range: { from: query.from, to: query.to, timeZone: query.timeZone, bucket: query.bucket },
    tokensSince: readTokensSince(database),
    totals: { ...spendOf(figures.total), ...activity },
    buckets,
    byEngine: grouped(figures.engines),
    byModel: grouped(figures.models),
    options: readOptions(database, query, seen, { isoLo: new Date(lo).toISOString(), isoHi: new Date(hi).toISOString() }),
  };
}
