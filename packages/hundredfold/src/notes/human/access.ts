import type { Database as DatabaseType } from "better-sqlite3";
import { sessionHasOnlyPersonBehind, sessionStanding } from "../../calendar/privacy/personal-employees.js";
import { personSlots, type Reader } from "../../calendar/privacy/readable.js";
import { requesterOf } from "../../calendar/privacy/requesters.js";
import { isRun } from "../../calendar/privacy/run-sessions.js";
import { memberIdOf } from "../../work-items/member-identity.js";

/**
 * Who may read a human note (specs/025-notes-canvas, P7), as far as the chats marked by one need it asked: a person reads
 * a note they own or are shared, and a chat reads it only through the one person it acts for. All of P7 and FR-031,
 * which takes this over, belongs in this module.
 */

/**
 * The person slots a chat reads notes with: those of the person it acts for with full access, while nobody else is behind
 * it. None for a scheduler run, a chat that acts on one board only, and a chat whose people are not recorded.
 */
function slotsOfChat(db: DatabaseType, sessionId: string, employee: string | null): string[] {
  if (isRun(db, sessionId)) return [];
  const standing = sessionStanding(db, sessionId, employee);
  const requester = requesterOf(db, sessionId);
  if (standing.kind === "stray" || (requester && requester.scopeBoard !== null)) return [];
  const person = standing.kind === "personal" ? standing.person : requester?.person;
  if (person === undefined || !sessionHasOnlyPersonBehind(db, sessionId, person)) return [];
  return personSlots(db, memberIdOf(person));
}

function slotsOfReader(db: DatabaseType, reader: Reader): readonly string[] {
  if (reader.kind === "person") return reader.slots;
  return reader.kind === "session" ? slotsOfChat(db, reader.sessionId, reader.employee) : [];
}

/**
 * Whether the reader may read the note. A purged or deleted note still answers, from the row and the people it leaves; a
 * note there is no row for is closed to everybody.
 */
export function mayReadNote(db: DatabaseType, reader: Reader, noteId: string): boolean {
  const slots = slotsOfReader(db, reader);
  return slots.length > 0 && db.prepare(`SELECT 1 FROM human_notes note, json_each(?) slot WHERE note.id = ? AND (note.owner = slot.value
      OR EXISTS (SELECT 1 FROM human_note_people shared WHERE shared.note_id = note.id AND shared.person = slot.value))`)
    .get(JSON.stringify(slots), noteId) !== undefined;
}
