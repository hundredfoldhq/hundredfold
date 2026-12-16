import type Database from 'better-sqlite3';

/**
 * A count of what moved through the gateway, one row per event: a message of a kind (who sent it and to whom), or a
 * problem (a message that did not arrive, a turn that failed, a turn a limit stopped). It stores no text, no title and
 * no error wording, only when, in which session, and which kind, so the Statistics page can add it up without
 * touching a message. The index holds every column the counts read.
 *
 * Nothing here may fail the thing it describes: a write that throws is logged and dropped.
 */
export const CREATE_MESSAGE_EVENTS_TABLE = `
CREATE TABLE IF NOT EXISTS message_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_message_events_at ON message_events (at_ms, kind, session_id)
`;

/**
 * A queued message that is cancelled before it ran, and a scheduled message that fails, are written by several paths
 * (a withdrawal, a replacement, a clear, a crash recovery, a failed send), so they are caught where the status changes
 * rather than at each. A message that ran is never cancelled, so none of these is counted twice.
 */
export const CREATE_NOT_DELIVERED_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS trg_message_events_queue_cancelled AFTER UPDATE OF status ON queue_items
WHEN OLD.status = 'pending' AND NEW.status = 'cancelled'
BEGIN
  INSERT INTO message_events (at_ms, session_id, kind) VALUES (CAST(unixepoch('subsec') * 1000 AS INTEGER), NEW.session_id, 'notDelivered');
END;
CREATE TRIGGER IF NOT EXISTS trg_message_events_scheduled_failed AFTER UPDATE OF status ON scheduled_messages
WHEN OLD.status <> 'failed' AND NEW.status = 'failed'
BEGIN
  INSERT INTO message_events (at_ms, session_id, kind) VALUES (CAST(unixepoch('subsec') * 1000 AS INTEGER), NEW.target_session_id, 'notDelivered');
END
`;

/** Todo comments are counted by when they were written, so the read seeks the range instead of scanning every comment. */
export const CREATE_COMMENTS_TIME_INDEX = `
CREATE INDEX IF NOT EXISTS idx_wi_comments_created ON work_item_comments (created_at, author_kind, author, deleted_at)
`;

/** Needs `queue_items`, `scheduled_messages` and `work_item_comments` to exist. */
export function migrateMessageEvents(database: Database.Database): void {
  database.exec(CREATE_MESSAGE_EVENTS_TABLE);
  database.exec(CREATE_NOT_DELIVERED_TRIGGERS);
  database.exec(CREATE_COMMENTS_TIME_INDEX);
}

