import { boardsOfSession } from "../calendar/privacy/marks.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { closedOwnerOf } from "../calendar/privacy/run-sessions.js";
import { recordFileStoredBy } from "../sessions/file-chats.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { handOver } from "./hand-over.js";
import { mayMessageSession } from "./private-session-gate.js";

interface StoredFile {
  id: string;
  /** The chat whose upload folder the file goes in, if any. */
  into: string | undefined;
  /** Whether a second copy was asked for, at a path of the caller's own. */
  copied: boolean;
}

/**
 * FR-078: what a session stores may hold what it has read. Where its own chat is closed to anybody, by a private board or
 * as a run's or a member's, the file is one of that chat, and a chat it is stored into takes what the session hands on,
 * as for a pushed file: so it must be one the session may push into. Returns why the file may not be stored, if it may not.
 *
 * Called before the file's bytes are written, so it is never there unmarked. A write that then fails leaves the marks, which
 * errs closed. A mark that cannot be written throws, and nothing is stored.
 */
export function markStoredFile(seen: Visibility, file: StoredFile): { status: 400 | 404; error: string } | undefined {
  const { reader } = seen;
  if (reader.kind !== "session") return undefined;
  const db = initDb();
  const by = reader.sessionId;
  if (boardsOfSession(db, by).length === 0 && closedOwnerOf(db, by) === undefined) return undefined;
  // The copy is judged by where it lies, which says nothing of whose it is.
  if (file.copied) return { status: 400, error: "a custom upload path is not open to a session that holds private content" };
  if (file.into && file.into !== by) {
    const target = getSession(file.into);
    // A folder that names no chat is read by everybody, so it is refused as a chat the session may not push into is.
    if (!target || !mayMessageSession(seen, target)) return { status: 404, error: "session not found" };
  }
  handOver({ kind: "session", callerId: by }, () => recordFileStoredBy(db, file.id, by), () => [file.into]);
  return undefined;
}
