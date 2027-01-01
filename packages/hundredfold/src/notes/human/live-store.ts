/**
 * A note's document in the database: its state, the changes not yet folded into it, and what is read off it for search
 * and files. The stored bytes are handed to the helper and never read here; only small parts of its own making are put
 * together.
 */
import type { Database } from "better-sqlite3"
import * as Y from "yjs"
import { recordNoteFiles } from "./files.js"
import { writeHistory, type HistoryWrite, retractUnplaced } from "./history-store.js"
import type { Retracted } from "./live-reported.js"
import type { Unplaced } from "./live-types.js"
import type { SearchText } from "./live-words.js"

const bytes = (data: Uint8Array): Buffer => Buffer.from(data.buffer, data.byteOffset, data.byteLength)

/** The stored document, oldest part first. Undefined for a note with no row, and for a purged one. */
export function storedParts(db: Database, noteId: string): { state: Buffer[]; log: Buffer[] } | undefined {
  if (!noteExists(db, noteId)) return undefined
  return {
    state: db.prepare("SELECT state FROM human_note_docs WHERE note_id = ?").pluck().all(noteId) as Buffer[],
    log: db.prepare("SELECT data FROM human_note_updates WHERE note_id = ? ORDER BY seq").pluck().all(noteId) as Buffer[],
  }
}

/**
 * A row is loaded in one transaction, and parts merged into it stay in their pieces, which cost more to load together
 * than apart. So only so much is merged into one row. A part is never cut.
 */
const ROW_BYTES = 16 * 1024

function rowsOf(parts: Uint8Array[]): Uint8Array[] {
  const rows: Uint8Array[][] = []
  let size = Infinity
  for (const part of parts) {
    size += part.length
    if (size > ROW_BYTES) {
      rows.push([])
      size = part.length
    }
    rows.at(-1)!.push(part)
  }
  return rows.map((row) => (row.length === 1 ? row[0] : Y.mergeUpdates(row)))
}

export interface Flush {
  /** What the document has changed by since the last one, a transaction at a time. */
  updates: Uint8Array[]
  /** Who made the newest of it, unless it is all the gateway's own mending. */
  by?: string
  /** For the search index, or nothing to leave it as it is. A title is absent from a document with no page. */
  search?: SearchText
  /** Whether the index is now behind the document, if that is not as it was. */
  behind?: boolean
  /** What the updates recorded, and late words of theirs that could not be placed. */
  history?: HistoryWrite[]
  unplaced?: Unplaced[]
  retracted?: Retracted[]
}

function index(db: Database, noteId: string, { title, body, canvas }: SearchText): void {
  if (title !== undefined) db.prepare("UPDATE human_notes SET title = ? WHERE id = ?").run(title, noteId)
  db.prepare("UPDATE human_notes SET has_canvas = ? WHERE id = ?").run(Number(canvas), noteId)
  const row = db.prepare("SELECT num, title FROM human_notes WHERE id = ?").get(noteId) as { num: number; title: string }
  db.prepare("DELETE FROM human_notes_fts WHERE rowid = ?").run(row.num)
  db.prepare("INSERT INTO human_notes_fts (rowid, title, body) VALUES (?, ?, ?)").run(row.num, row.title, body)
}

/** What a list, search and the files say of a note, from words read of all of what is now stored. */
export function storeWords(db: Database, noteId: string, words: SearchText): void {
  index(db, noteId, words)
  recordNoteFiles(db, noteId, words.files)
  db.prepare("UPDATE human_notes SET words_behind = 0 WHERE id = ?").run(noteId)
}

/** Whether the search index may be behind what is stored of the note. */
export const wordsBehind = (db: Database, noteId: string): boolean =>
  !!db.prepare("SELECT words_behind FROM human_notes WHERE id = ?").pluck().get(noteId)

export const noteExists = (db: Database, noteId: string): boolean =>
  !!db.prepare("SELECT 1 FROM human_notes WHERE id = ? AND purged_at IS NULL").get(noteId)

/**
 * In one transaction, committed when this returns: it outlives the gateway being killed, though not the machine losing
 * power. Answers with how many rows it added, or nothing for a note that has been purged meanwhile.
 */
export function writeParts(db: Database, noteId: string, flush: Flush): number | undefined {
  const { updates, by, search, behind, history = [], unplaced = [], retracted = [] } = flush
  return db.transaction(() => {
    if (!noteExists(db, noteId)) return undefined
    const insert = db.prepare(`INSERT INTO human_note_updates (note_id, seq, data)
      SELECT ?, coalesce(max(seq), 0) + 1, ? FROM human_note_updates WHERE note_id = ?`)
    const rows = rowsOf(updates)
    for (const row of rows) insert.run(noteId, bytes(row), noteId)
    if (by !== undefined) {
      db.prepare("UPDATE human_notes SET updated_at = ?, updated_by = ? WHERE id = ?")
        .run(new Date().toISOString(), by, noteId)
    }
    if (search) {
      index(db, noteId, search)
      recordNoteFiles(db, noteId, search.files)
    }
    if (behind !== undefined) db.prepare("UPDATE human_notes SET words_behind = ? WHERE id = ?").run(Number(behind), noteId)
    writeHistory(db, noteId, history, unplaced)
    // After those are in: a report can be made and taken back within one write.
    retractUnplaced(db, noteId, retracted)
    return rows.length
  }).immediate()
}

/** Puts the whole document in place of the state and the log it was made of. */
export function foldParts(db: Database, noteId: string, state: Uint8Array): void {
  db.transaction(() => {
    if (!noteExists(db, noteId)) return
    db.prepare("INSERT OR REPLACE INTO human_note_docs (note_id, state) VALUES (?, ?)").run(noteId, bytes(state))
    db.prepare("DELETE FROM human_note_updates WHERE note_id = ?").run(noteId)
  }).immediate()
}
