import type Database from "better-sqlite3";
import { getMeta, setMeta } from "./migrate.js";

/**
 * Which chats a stored file was given to (docs/internals/private-boards.md, "Files in a chat"). The chat a file was
 * uploaded to or published in is already in its path (`file-chats.ts`), so a row here is a chat it was given to as well.
 * A side table: no existing table changes, and a gateway from before it opens the database and leaves it alone.
 */
export const CREATE_FILE_CHATS_TABLE = `
CREATE TABLE IF NOT EXISTS file_chats (
  file_id    TEXT NOT NULL,
  session_id TEXT NOT NULL,
  PRIMARY KEY (file_id, session_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_file_chats_session ON file_chats (session_id)
`;

/** `/api/files/` is 11 characters, so the id starts at the 12th. */
const idIn = (media: string): string => `substr(json_extract(${media}, entry.fullkey || '.url'), 12)`;
const namesFile = (media: string): string => `json_extract(${media}, entry.fullkey || '.url') LIKE '/api/files/_%'`;

/**
 * A message's media is written by many paths (a send, a spawn, a delegation, a push, a delivery, a copy of the chat), so
 * it is caught where the row lands. A trigger stays in the database, so it also holds while an older gateway runs on it.
 * Replaced on every start, so an older definition never lingers.
 */
export const CREATE_FILE_CHATS_TRIGGER = `
DROP TRIGGER IF EXISTS trg_file_chats_media;
CREATE TRIGGER trg_file_chats_media AFTER INSERT ON messages
WHEN NEW.media IS NOT NULL AND json_valid(NEW.media)
BEGIN
  INSERT OR IGNORE INTO file_chats (file_id, session_id)
  SELECT ${idIn("NEW.media")}, NEW.session_id FROM json_each(NEW.media) entry WHERE ${namesFile("NEW.media")};
END
`;

const FILLED_KEY = "file_chats_filled";

const FILL_FROM_MESSAGES = `
WITH given AS MATERIALIZED (SELECT session_id, media FROM messages WHERE media IS NOT NULL AND json_valid(media))
INSERT OR IGNORE INTO file_chats (file_id, session_id)
SELECT ${idIn("given.media")}, given.session_id FROM given, json_each(given.media) entry WHERE ${namesFile("given.media")}
`;

/** Needs `messages` and `meta`. The files already on messages are filled in once, with the trigger, in one transaction. */
export function migrateFileChats(database: Database.Database): void {
  database.exec(CREATE_FILE_CHATS_TABLE);
  database.exec(CREATE_FILE_CHATS_TRIGGER);
  if (getMeta(database, FILLED_KEY)) return;
  database.exec(FILL_FROM_MESSAGES);
  setMeta(database, FILLED_KEY, "1");
}
