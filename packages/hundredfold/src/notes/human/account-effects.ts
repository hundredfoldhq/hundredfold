/**
 * What removing an account, or making an owner a member, does to notes (specs/025-notes-canvas: data-model.md, "States of
 * a note"). Rows only: the account code runs these inside the transaction that changes the account, so that neither is ever
 * half done. Files, open pages and lists follow from what the rows then say (account-watch.ts).
 */
import type { Database } from "better-sqlite3"
import { memberIdentity } from "../../work-items/member-identity.js"
import { purgeRows } from "./purge.js"

export interface NotesAtRemoval {
  /** Gone for good with the account. */
  purged: string[]
  /** Theirs, and shared: they stay with their people, and belong to nobody. */
  kept: string[]
}

/**
 * Of the account's notes, those nobody else has, and those in Deleted, which only their owner could open or restore. And of
 * the notes that have no owner, those this account is the last to have.
 */
export function notesAtRemoval(db: Database, userId: string): NotesAtRemoval {
  const person = memberIdentity(userId)
  const own = db.prepare(`SELECT id, deleted_at IS NULL AND EXISTS (SELECT 1 FROM human_note_people p WHERE p.note_id = n.id) AS shared
    FROM human_notes n WHERE owner = ? AND purged_at IS NULL`).all(person) as { id: string; shared: number }[]
  const last = db.prepare(`SELECT n.id FROM human_note_people mine JOIN human_notes n ON n.id = mine.note_id
    WHERE mine.person = @person AND n.owner IS NULL AND n.purged_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM human_note_people p WHERE p.note_id = n.id AND p.person <> @person)`)
    .pluck().all({ person }) as string[]
  return {
    purged: [...own.filter((note) => !note.shared).map((note) => note.id), ...last],
    kept: own.filter((note) => note.shared).map((note) => note.id),
  }
}

/** How many notes removing the account would delete, and how many of theirs would stay with other people. */
export function removalNumbers(db: Database, userId: string): { deleted: number; stays: number } {
  const { purged, kept } = notesAtRemoval(db, userId)
  return { deleted: purged.length, stays: kept.length }
}

/** A note that belongs to nobody is open to no agent but those that work for its people. */
function closeToAgents(db: Database, noteId: string): void {
  db.prepare("UPDATE human_notes SET open_to_company = 0 WHERE id = ?").run(noteId)
  db.prepare("DELETE FROM human_note_departments WHERE note_id = ?").run(noteId)
}

/** Its notes, its shares in other people's notes, its presses on Start and the words it was still to be offered back. */
export function removeNotesOfAccount(db: Database, userId: string): void {
  const person = memberIdentity(userId)
  db.transaction(() => {
    const { purged, kept } = notesAtRemoval(db, userId)
    for (const table of ["human_note_people", "human_note_app_starts", "human_note_unplaced"]) {
      db.prepare(`DELETE FROM ${table} WHERE person = ?`).run(person)
    }
    for (const noteId of purged) purgeRows(db, noteId)
    for (const noteId of kept) {
      db.prepare("UPDATE human_notes SET owner = NULL WHERE id = ?").run(noteId)
      closeToAgents(db, noteId)
    }
  })()
}

/** Only an instance owner's note is open to the company's agents or to a department (FR-034), those in Deleted included. */
export function closeNotesOfNewMember(db: Database, userId: string): void {
  const own = db.prepare("SELECT id FROM human_notes WHERE owner = ?").pluck().all(memberIdentity(userId)) as string[]
  db.transaction(() => {
    for (const noteId of own) closeToAgents(db, noteId)
  })()
}
