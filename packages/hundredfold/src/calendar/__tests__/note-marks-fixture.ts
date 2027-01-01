import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Rows the note-mark tests write directly: no route makes a human note or reads one yet, and the reading rules take the
 * tables as they find them.
 */

const AT = "2026-01-01T00:00:00.000Z";
let made = 0;

export interface NoteRow {
  owner?: string | null;
  sharedWith?: readonly string[];
  title?: string;
  purged?: boolean;
}

/** A note, and its sixteen-character id. */
export function makeNote(db: DatabaseType, note: NoteRow = {}): string {
  const id = `note${String(++made).padStart(12, "0")}`;
  db.prepare(`INSERT INTO human_notes (id, owner, title, folder, open_to_company, locked, created_at, updated_at, updated_by, deleted_at, purged_at)
    VALUES (?, ?, ?, '', 0, 0, ?, ?, 'test', ?, ?)`)
    .run(id, note.owner === undefined ? "@operator" : note.owner, note.title ?? "a note", AT, AT, note.purged ? AT : null, note.purged ? AT : null);
  for (const person of note.sharedWith ?? []) shareNote(db, id, person);
  return id;
}

export function shareNote(db: DatabaseType, noteId: string, person: string): void {
  db.prepare("INSERT OR REPLACE INTO human_note_people (note_id, person, role, since) VALUES (?, ?, 'read', ?)").run(noteId, person, AT);
}

export function unshareNote(db: DatabaseType, noteId: string, person: string): void {
  db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(noteId, person);
}

export function markNote(db: DatabaseType, sessionId: string, noteId: string, at: string = new Date().toISOString()): void {
  db.prepare("INSERT OR REPLACE INTO session_note_marks (session_id, note_id, first_at, last_at) VALUES (?, ?, ?, ?)")
    .run(sessionId, noteId, at, at);
}

export const notesOf = (db: DatabaseType, sessionId: string): string[] =>
  db.prepare("SELECT note_id FROM session_note_marks WHERE session_id = ? ORDER BY 1").pluck().all(sessionId) as string[];

export function clearNotes(db: DatabaseType): void {
  for (const table of ["session_note_marks", "human_notes", "human_note_people"]) db.exec(`DELETE FROM ${table}`);
}
