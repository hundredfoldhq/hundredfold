/**
 * The turns a signed-out login stopped, until somebody signs in and one is answered.
 *
 * One row per owed turn, not per session: the messages queued behind a refused one are refused
 * in turn, and each is owed. A row that has a queue item names it (that row is replayed); a turn
 * with none (a connector's or a cron job's) keeps its own prompt, and is given a queue item when it is restarted.
 *
 * A restarted turn keeps its row, marked `restarted`, until the provider has answered it: a gateway that dies meanwhile
 * reads from it what the queue item does not hold, and a turn that never got an answer is owed again. Rows live
 * beside the queue they replay, so taking one and re-arming its queue item is one transaction.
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
  operator_turn INTEGER NOT NULL DEFAULT 0,
  stopped_at    TEXT NOT NULL,
  restarted     INTEGER NOT NULL DEFAULT 0,
  tried_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_login_stops_session ON login_stops(session_id);
`;
