import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Where an order between two Todos on the calendar is kept (specs/024-calendar-order/data-model.md). Side tables like the
 * rest of the calendar's: no foreign keys, and a reader tolerates a missing Todo or repeat.
 */

/**
 * `later_id` and `earlier_id` are each a Todo id or a repeating Todo's `ser_…`. Which of two rows is newer decides a loop.
 * `must_since` is when the order last began to count as "Must come after": only a skip made later takes a day with it. Null while it does not count.
 */
export const CALENDAR_ORDERS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_orders (
  id           TEXT PRIMARY KEY,
  later_id     TEXT NOT NULL,
  earlier_id   TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('after', 'must_after')),
  must_since   TEXT,
  set_aside_by TEXT,
  set_aside_at TEXT,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  CHECK (later_id <> earlier_id),
  CHECK ((set_aside_by IS NULL) = (set_aside_at IS NULL))
)`;

/** A "Blocked by" link the calendar is told to ignore. The link itself stays in `work_item_relations`. */
export const CALENDAR_LINKS_SET_ASIDE_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_links_set_aside (
  earlier_id   TEXT NOT NULL,
  later_id     TEXT NOT NULL,
  set_aside_by TEXT NOT NULL,
  set_aside_at TEXT NOT NULL,
  PRIMARY KEY (earlier_id, later_id)
)`;

/** When an earlier one's planned time ended without it being done, for the pairs that stop waiting then. */
export const CALENDAR_TURNS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_turns (
  todo_id  TEXT PRIMARY KEY,
  ended_at TEXT NOT NULL
)`;

/** A repeat's Todo made before its time because a later repeat's Todo waits for it; `made_for` is that later Todo. */
export const CALENDAR_MADE_EARLY_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_made_early (
  todo_id  TEXT PRIMARY KEY,
  made_for TEXT NOT NULL
)`;

/** Added after every table before them, so they go at the very end of `V2_ADDITIVE_TABLES`. */
export const ORDER_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  {
    name: "calendar_orders",
    tableDdl: CALENDAR_ORDERS_TABLE_DDL,
    ddl: `${CALENDAR_ORDERS_TABLE_DDL};
CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_orders_pair ON calendar_orders(later_id, earlier_id);
CREATE INDEX IF NOT EXISTS idx_calendar_orders_earlier ON calendar_orders(earlier_id);`,
  },
  { name: "calendar_links_set_aside", tableDdl: CALENDAR_LINKS_SET_ASIDE_TABLE_DDL, ddl: `${CALENDAR_LINKS_SET_ASIDE_TABLE_DDL};` },
  { name: "calendar_turns", tableDdl: CALENDAR_TURNS_TABLE_DDL, ddl: `${CALENDAR_TURNS_TABLE_DDL};` },
  { name: "calendar_made_early", tableDdl: CALENDAR_MADE_EARLY_TABLE_DDL, ddl: `${CALENDAR_MADE_EARLY_TABLE_DDL};` },
];

export const ORDERS_SINCE_MARKER = "calendar_orders_since";

/** Write down, once, when orders began: a Todo cancelled before then holds nothing (FR-037). Needs `meta` to exist. */
export function markOrdersSince(db: DatabaseType, now = new Date()): void {
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(ORDERS_SINCE_MARKER, now.toISOString());
}

/** That moment, or nothing before it on a database that was never marked. */
export function ordersSince(db: DatabaseType): string {
  return (db.prepare("SELECT value FROM meta WHERE key = ?").pluck().get(ORDERS_SINCE_MARKER) as string | undefined) ?? "";
}
