/**
 * What makes a session held, written down when it is made (see held-sessions.ts).
 *
 * `held_sessions`: one row for each session whose person was not an active owner as it was made. The row is written
 * in the write that makes the session and is never changed afterwards, except to close it: a held session stays what
 * it was made.
 *
 * `held_engine_checks`: what the gateway found out about one version of an engine under one revision of the hold,
 * so that a turn runs only on a version that has passed (version-gate.ts).
 *
 * `member_chat_stops`: who ended a member's chat last, and why, so that the member is told it was an owner (member-chat-stops.ts).
 * One row for each chat, replaced by a later stop and removed by the next thing the member sends.
 */
export const HELD_SESSIONS_DDL = `
CREATE TABLE IF NOT EXISTS held_sessions (
  session_id    TEXT PRIMARY KEY,
  person        TEXT NOT NULL,
  toolset       TEXT NOT NULL,
  tools         TEXT NOT NULL,
  made_at       TEXT NOT NULL,
  closed_at     TEXT,
  closed_reason TEXT
);
CREATE TABLE IF NOT EXISTS held_engine_checks (
  engine        TEXT NOT NULL,
  version       TEXT NOT NULL,
  revision      TEXT NOT NULL,
  status        TEXT NOT NULL,
  detail        TEXT,
  checked_at    TEXT NOT NULL,
  PRIMARY KEY (engine, version, revision)
);
CREATE TABLE IF NOT EXISTS member_chat_stops (
  session_id TEXT PRIMARY KEY,
  by         TEXT NOT NULL CHECK (by IN ('owner', 'member')),
  reason     TEXT NOT NULL,
  at         TEXT NOT NULL
);
`;
