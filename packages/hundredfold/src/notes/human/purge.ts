/**
 * Deleting a note for good (specs/025-notes-canvas: data-model.md, "States of a note"): everything it held goes, and its
 * row and its people stay, to answer for the chats that read it (FR-032). Its id never opens anything again.
 *
 * Nothing here decides who may: the route asks `access.ts`, and the sweep takes only what has had its 30 days.
 */
import type { Database } from "better-sqlite3"
import { logger } from "../../shared/logger.js"
import { removeNoteFiles } from "./files.js"
import { purgeHistory } from "./history-store.js"
import type { LiveNotes } from "./live-types.js"
import { dropNewNote, markCopied } from "./note-rows.js"

/** How long a deleted note can be restored. */
export const NOTE_DELETED_DAYS = 30

export interface Purging {
  db: Database
  home: string
  /** The gateway's live notes, if any has been opened. */
  notes: LiveNotes | undefined
}

/** What is kept by note besides its row, its people, its files and its history, which `purgeHistory` takes. */
const HELD = [
  "human_note_docs", "human_note_updates", "human_note_reads", "human_note_stops", "human_note_departments", "human_note_copies",
  "human_note_app_starts",
]

/** Answers with everybody who still had the note, to be told it is gone. */
export function purgeNote({ db, home, notes }: Purging, noteId: string): string[] {
  // Of a note in Deleted that is its owner alone: the others were told when it went there.
  const had = db.prepare(`SELECT owner FROM human_notes WHERE id = @noteId AND owner IS NOT NULL
    UNION SELECT p.person FROM human_note_people p JOIN human_notes n ON n.id = p.note_id
      WHERE p.note_id = @noteId AND n.deleted_at IS NULL`).pluck().all({ noteId }) as string[]
  purgeRows(db, noteId)
  clearPurged({ db, home, notes }, noteId)
  return had
}

/** The part of a purge that is all rows, done whole or not at all, and inside a wider transaction where it is part of one. */
export function purgeRows(db: Database, noteId: string): void {
  const at = new Date().toISOString()
  db.transaction(() => {
    db.prepare(`UPDATE human_notes SET title = '', folder = '', made_from = NULL, has_canvas = 0, words_behind = 0,
      deleted_at = coalesce(deleted_at, ?), purged_at = ? WHERE id = ?`).run(at, at, noteId)
    db.prepare("DELETE FROM human_notes_fts WHERE rowid = (SELECT num FROM human_notes WHERE id = ?)").run(noteId)
    for (const table of HELD) db.prepare(`DELETE FROM ${table} WHERE note_id = ?`).run(noteId)
    purgeHistory(db, noteId)
  }).immediate()
}

/** What a purged note still has outside its rows: the copy held for its open pages, and its files. */
export function clearPurged({ db, home, notes }: Purging, noteId: string): void {
  notes?.discard(noteId)
  try {
    removeNoteFiles(db, home, noteId)
  } catch (error) {
    // The hourly sweep takes a purged note's files.
    logger.warn(`The files of note ${noteId} were not removed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Leaves nothing of a copy that was not finished. The document goes first and the mark last: stopped part way, it is
 * without a document at the next start, which finishes clearing it (`dropUnfinishedCopies`).
 */
export function dropCopy(db: Database, home: string, noteId: string): void {
  db.transaction(() => {
    for (const table of ["human_note_docs", "human_note_updates"]) {
      db.prepare(`DELETE FROM ${table} WHERE note_id = ?`).run(noteId)
    }
  }).immediate()
  purgeHistory(db, noteId)
  removeNoteFiles(db, home, noteId)
  db.transaction(() => {
    dropNewNote(db, noteId)
    markCopied(db, noteId)
  }).immediate()
}

/**
 * For the gateway's start, before anything can be asked of it. A copy still marked as being made whose document was stored
 * is whole, its files having been linked before that, and stays. Any other is never finished, and is cleared.
 */
export function dropUnfinishedCopies(db: Database, home: string): void {
  const stored = db.prepare(`SELECT EXISTS (SELECT 1 FROM human_note_docs WHERE note_id = @noteId)
    OR EXISTS (SELECT 1 FROM human_note_updates WHERE note_id = @noteId)`).pluck()
  for (const noteId of db.prepare("SELECT note_id FROM human_note_copies").pluck().all() as string[]) {
    try {
      if (stored.get({ noteId })) markCopied(db, noteId)
      else dropCopy(db, home, noteId)
    } catch (error) {
      logger.warn(`The unfinished copy ${noteId} was not cleared: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/** Purges what was deleted long enough ago. */
export function purgeExpiredNotes(purging: Purging, now = Date.now()): { id: string; had: string[] }[] {
  const before = new Date(now - NOTE_DELETED_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const due = purging.db.prepare("SELECT id FROM human_notes WHERE purged_at IS NULL AND deleted_at <= ?")
    .pluck().all(before) as string[]
  return due.flatMap((id) => {
    try {
      return [{ id, had: purgeNote(purging, id) }]
    } catch (error) {
      // It is still due the next hour, and the others are not held up by it.
      logger.warn(`Note ${id} was not purged: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  })
}
