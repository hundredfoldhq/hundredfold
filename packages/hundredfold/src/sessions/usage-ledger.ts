import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { TurnTokenUsage } from '../shared/types.js';
import { TERMINAL_SESSION_ENGINE, TERMINAL_SESSION_SOURCE } from '../terminals/session.js';
import { REMOTE_MCP_SESSION_SOURCE } from './remote-mcp-session.js';
import { accountOfRow, type RunAccount } from './run-account.js';

/**
 * What every turn used: its tokens, cost and engine time, kept for as long as the database is.
 *
 * `engine_spend` beside it is the allowance meters' ledger: it has no tokens, drops free turns and is pruned after
 * 35 days. This one answers what was used over any period, so it keeps a row for every turn and never forgets.
 *
 * A turn is one row per model that answered it (sub-agents can run on another), joined by `turn_id`. `turns` and
 * `duration_ms` are the whole turn's and sit on its first row only, so a plain SUM is right. Tokens are NULL when the
 * engine reported none, which is not zero. The session's attributes are copied, not joined: deleting a session does
 * not take back what it used, and hence no foreign key.
 *
 * `unpriced_turns` is how many of the turns recorded had a cost nobody could work out, which `cost` leaves out: it is on
 * the first row of a record, as `turns` is, and NULL where nothing said. The budget cap reads it to warn that its sum is short.
 *
 * `account` is the login the turn ran on (`run-account.ts`), in the key Limits lists it under. NULL is not known: the
 * rows copied from `engine_spend`, and any record whose run did not say.
 */
const CREATE_TURN_USAGE_TABLE = `
CREATE TABLE IF NOT EXISTS turn_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  turn_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  engine TEXT NOT NULL,
  model TEXT,
  employee TEXT,
  source TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  turns INTEGER NOT NULL,
  duration_ms INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  cost REAL,
  account TEXT,
  unpriced_turns INTEGER
);
CREATE INDEX IF NOT EXISTS idx_turn_usage_at ON turn_usage (at_ms)
`;

/**
 * A `sessions` row's `UsageSource`. The order matters: a Todo's session has the source `web` and a parent too.
 * Calendar runs and board hooks start by themselves, as a cron job does. Whatever is left is a connector's name.
 */
export function usageSourceSql(alias: string): string {
  return `CASE
    WHEN ${alias}.source IN ('cron', 'calendar', 'hook') THEN 'cron'
    WHEN ${alias}.source NOT IN ('web', 'delegation', 'talk', 'terminal') THEN 'connector'
    WHEN ${alias}.work_item_id IS NOT NULL THEN 'todo'
    WHEN ${alias}.source = 'delegation' OR ${alias}.parent_session_id IS NOT NULL THEN 'agent'
    ELSE 'web'
  END`;
}

/** Whether a `sessions` row is an agent's. A terminal and a remote connector's anchor are rows there too, and no engine
 *  ever runs in either. */
export function agentSessionSql(alias: string): string {
  return `(COALESCE(${alias}.source, '') NOT IN ('${TERMINAL_SESSION_SOURCE}', '${REMOTE_MCP_SESSION_SOURCE}') AND COALESCE(${alias}.engine, '') <> '${TERMINAL_SESSION_ENGINE}')`;
}

/** Creates the ledger. The first time, it starts with the costs `engine_spend` still holds, whose tokens nobody kept.
 *  A ledger made before it kept the account, or the unpriced turns, gets the column, NULL on every row it already has. */
export function migrateUsageLedger(database: Database.Database): void {
  const exists = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'turn_usage'").get();
  database.exec(CREATE_TURN_USAGE_TABLE);
  if (exists) {
    const columns = database.prepare("PRAGMA table_info(turn_usage)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'account')) database.exec('ALTER TABLE turn_usage ADD COLUMN account TEXT');
    if (!columns.some((column) => column.name === 'unpriced_turns')) database.exec('ALTER TABLE turn_usage ADD COLUMN unpriced_turns INTEGER');
    return;
  }
  database.exec(`
    INSERT INTO turn_usage (turn_id, session_id, engine, model, employee, source, at_ms, turns, cost)
    SELECT 'spend:' || e.id, e.session_id, e.engine, NULLIF(e.model, ''), NULLIF(s.employee, ''),
           CASE WHEN s.id IS NULL THEN 'web' ELSE ${usageSourceSql('s')} END, e.at_ms, 1, e.cost
    FROM engine_spend e LEFT JOIN sessions s ON s.id = e.session_id
    ORDER BY e.id
  `);
}

/** What a turn used, as `recordTurnAccounting` has it. */
export interface TurnUsageRecord {
  /** 1 for a turn's own receipt, whatever the engine's turn count says, else 0: the screen shows this number as turns. */
  turns: number;
  /** What `engine.run()` took. Absent for work recorded between turns. */
  durationMs?: number;
  /** The turn's cost; absent is unknown. Goes on the first row when no entry carries its own. */
  cost?: number;
  /** Of the turns this records, those whose cost is unknown and so missing from `cost`. Goes on the first row. */
  unpricedTurns?: number;
  usage?: TurnTokenUsage[];
}

/**
 * Write a turn's rows: one per entry of `usage`, or one with NULL tokens when the engine reported none. `engine` and
 * `model` are what ran, and default to the session's. The session's other attributes are copied from its row now.
 * `login` is what the run was started on: its account goes on every row of an engine it ran, never what the session
 * runs on by now. A session deleted meanwhile has no row to copy from, and nothing is written, as with its cost.
 */
export function recordTurnUsage(
  database: Database.Database,
  sessionId: string,
  atMs: number,
  ran: { engine?: string; model?: string; login?: RunAccount },
  turn: TurnUsageRecord,
): void {
  // Nothing to say: not a turn, and no tokens, cost or time either.
  if (turn.turns === 0 && !turn.usage?.length && !turn.cost && turn.durationMs === undefined) return;
  const session = database.prepare('SELECT engine, model FROM sessions WHERE id = ?').get(sessionId) as { engine: string; model: string | null } | undefined;
  if (!session) return;
  const engine = ran.engine ?? session.engine;
  const entries: Array<TurnTokenUsage | undefined> = turn.usage?.length ? turn.usage : [undefined];
  const turnId = randomUUID();
  const insert = database.prepare(
    `INSERT INTO turn_usage (turn_id, session_id, engine, model, employee, source, at_ms, turns, duration_ms,
                             input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, account, unpriced_turns)
     SELECT ?, s.id, COALESCE(?, s.engine), NULLIF(COALESCE(?, s.model), ''), NULLIF(s.employee, ''), ${usageSourceSql('s')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     FROM sessions s WHERE s.id = ?`,
  );
  const withOwnCost = entries.some((entry) => entry?.cost !== undefined);
  entries.forEach((entry, index) => {
    const first = index === 0;
    const model = entry?.model ?? ran.model;
    insert.run(
      turnId, ran.engine ?? null, model ?? null, atMs,
      ...firstRowColumns(first, turn),
      ...tokenColumns(entry), costOf(entry, first, withOwnCost, turn.cost) ?? null,
      accountOfRow(ran.login, engine, model ?? session.model), turn.unpricedTurns === undefined || !first ? null : turn.unpricedTurns, sessionId,
    );
  });
}

/** The columns a record's first row carries and the others leave empty: its turns and its engine time. */
function firstRowColumns(first: boolean, turn: TurnUsageRecord): [number, number | null] {
  return first ? [turn.turns, turn.durationMs ?? null] : [0, null];
}

/** An entry's four token columns; all NULL for a turn that reported none, which is not zero. */
function tokenColumns(entry: TurnTokenUsage | undefined): Array<number | null> {
  if (!entry) return [null, null, null, null];
  return [entry.inputTokens, entry.outputTokens, entry.cacheReadTokens ?? 0, entry.cacheWriteTokens ?? 0];
}

/** The cost a row carries: its entry's own, else (when no entry of the turn has one) the turn's on the first row. A turn's
 *  cost of 0 beside tokens nobody priced is an unknown price, not a free turn. */
function costOf(entry: TurnTokenUsage | undefined, first: boolean, withOwnCost: boolean, turnCost: number | undefined): number | undefined {
  if (!entry) return turnCost;
  if (withOwnCost) return entry.cost;
  return first && turnCost !== 0 ? turnCost : undefined;
}
