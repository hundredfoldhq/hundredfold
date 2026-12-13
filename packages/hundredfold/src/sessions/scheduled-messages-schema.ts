/**
 * Messages a sender asked to have delivered later (`scheduled_messages`).
 *
 * Additive and standalone, never a column on `sessions`. A row is the sender's
 * intent, not a queue item: nothing here is in front of the target session
 * until the ticker replays the send through `POST /api/sessions/:id/message`,
 * so every guard on that route judges it when it fires. `sending` is the claim
 * (at most once): a row found in it at boot is failed, never retried.
 *
 * No foreign key to `sessions`: a target or sender deleted before the time
 * fails the row with the reason instead of silently dropping the sender's text.
 */
export const CREATE_SCHEDULED_MESSAGES_TABLE = `
CREATE TABLE IF NOT EXISTS scheduled_messages (
  id TEXT PRIMARY KEY,
  target_session_id TEXT NOT NULL,
  sender_kind TEXT NOT NULL CHECK (sender_kind IN ('operator', 'session')),
  sender_session_id TEXT,
  user_id TEXT,
  message TEXT NOT NULL,
  attachments TEXT,
  send_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'cancelled', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_scheduled_messages_due ON scheduled_messages (status, send_at);
CREATE INDEX IF NOT EXISTS idx_scheduled_messages_target ON scheduled_messages (target_session_id)
`;
