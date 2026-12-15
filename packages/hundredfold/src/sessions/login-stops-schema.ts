/**
 * The turns a signed-out login stopped, until somebody signs in and asks for them again.
 *
 * One row per owed turn, not per session: the messages queued behind a refused one are refused
 * in turn, and each is owed. A row that has a queue item names it (that row is replayed); a turn
 * with none (a connector's or a cron job's) keeps its own prompt. Rows live beside the queue they replay, so
 * taking one and re-arming its queue item is one transaction.
 */
export const LOGIN_STOPS_DDL = `
CREATE TABLE IF NOT EXISTS login_stops (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    TEXT NOT NULL,
  login_key     TEXT NOT NULL,
  attempt_token TEXT NOT NULL,
  queue_item_id TEXT UNIQUE,
  prompt        TEXT,
  attachments   TEXT,
  stopped_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_stops_session ON login_stops(session_id);
`;
