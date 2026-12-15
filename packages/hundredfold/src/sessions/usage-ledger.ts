import type Database from 'better-sqlite3';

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
  cost REAL
);
CREATE INDEX IF NOT EXISTS idx_turn_usage_at ON turn_usage (at_ms)
`;

/** A `sessions` row's `UsageSource`. The order matters: a Todo's session has the source `web` and a parent too. */
export function usageSourceSql(alias: string): string {
  return `CASE
    WHEN ${alias}.source = 'cron' THEN 'cron'
    WHEN ${alias}.source NOT IN ('web', 'delegation', 'talk', 'terminal') THEN 'connector'
    WHEN ${alias}.work_item_id IS NOT NULL THEN 'todo'
    WHEN ${alias}.source = 'delegation' OR ${alias}.parent_session_id IS NOT NULL THEN 'agent'
    ELSE 'web'
  END`;
}

/** Creates the ledger. The first time, it starts with the costs `engine_spend` still holds, whose tokens nobody kept. */
export function migrateUsageLedger(database: Database.Database): void {
  const exists = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'turn_usage'").get();
  database.exec(CREATE_TURN_USAGE_TABLE);
  if (exists) return;
  database.exec(`
    INSERT INTO turn_usage (turn_id, session_id, engine, model, employee, source, at_ms, turns, cost)
    SELECT 'spend:' || e.id, e.session_id, e.engine, e.model, NULLIF(s.employee, ''),
           CASE WHEN s.id IS NULL THEN 'web' ELSE ${usageSourceSql('s')} END, e.at_ms, 1, e.cost
    FROM engine_spend e LEFT JOIN sessions s ON s.id = e.session_id
    ORDER BY e.id
  `);
}
