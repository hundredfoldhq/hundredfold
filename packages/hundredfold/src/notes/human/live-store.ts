/** A note's document in the database: its state, the changes not yet folded into it, and what is read off it for search and files. */
import type { Database } from "better-sqlite3"
import * as Y from "yjs"
import { fileSources } from "./file-sources.js"
import { recordNoteFiles } from "./files.js"

const bytes = (data: Uint8Array): Buffer => Buffer.from(data.buffer, data.byteOffset, data.byteLength)

/** The stored document, oldest part first. Undefined for a note with no row, and for a purged one. */
export function storedParts(db: Database, noteId: string): { state: Buffer[]; log: Buffer[] } | undefined {
  if (!db.prepare("SELECT 1 FROM human_notes WHERE id = ? AND purged_at IS NULL").get(noteId)) return undefined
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
  /** For the search index, or nothing if the text is as it was. A title is absent from a document with no page. */
  search?: SearchText
}

export interface SearchText {
  title?: string
  body: string
  /** The sources the document names, read with its words and recorded with them (files.ts). */
  files: string[]
}

function index(db: Database, noteId: string, { title, body }: SearchText): void {
  if (title !== undefined) db.prepare("UPDATE human_notes SET title = ? WHERE id = ?").run(title, noteId)
  const row = db.prepare("SELECT num, title FROM human_notes WHERE id = ?").get(noteId) as { num: number; title: string }
  db.prepare("DELETE FROM human_notes_fts WHERE rowid = ?").run(row.num)
  db.prepare("INSERT INTO human_notes_fts (rowid, title, body) VALUES (?, ?, ?)").run(row.num, row.title, body)
}

/**
 * In one transaction, committed when this returns: it outlives the gateway being killed, though not the machine losing
 * power. Answers with how many rows it added, or nothing for a note that has been purged meanwhile.
 */
export function writeParts(db: Database, noteId: string, { updates, by, search }: Flush): number | undefined {
  return db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM human_notes WHERE id = ? AND purged_at IS NULL").get(noteId)) return undefined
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
    return rows.length
  }).immediate()
}

/** Puts the loaded document in place of the state and the log it was made of. */
export function foldParts(db: Database, noteId: string, doc: Y.Doc): void {
  db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM human_notes WHERE id = ? AND purged_at IS NULL").get(noteId)) return
    db.prepare("INSERT OR REPLACE INTO human_note_docs (note_id, state) VALUES (?, ?)")
      .run(noteId, bytes(Y.encodeStateAsUpdate(doc)))
    db.prepare("DELETE FROM human_note_updates WHERE note_id = ?").run(noteId)
  }).immediate()
}

/** Words a block holds as plain values. */
const PLAIN_WORDS = ["prop:caption", "prop:name"]

/** Every text under a value, in order. With no recursion: an editor decides how deep a value goes. */
function collect(value: unknown, into: string[]): void {
  const left = [value]
  while (left.length) {
    const next = left.pop()
    if (next instanceof Y.Text) into.push(next.toString())
    else if (next instanceof Y.Map) for (const inner of [...next.values()].reverse()) left.push(inner)
    else if (next instanceof Y.Array) for (const inner of next.toArray().reverse()) left.push(inner)
  }
}

function wordsOf(block: Y.Map<unknown>, into: string[]): void {
  for (const [key, value] of block) {
    if (key === "sys:children" || key === "prop:title" && block.get("sys:flavour") === "affine:page") continue
    if (PLAIN_WORDS.includes(key) && typeof value === "string") into.push(value)
    else collect(value, into)
  }
}

/** The title and the words of a note, canvas included, in reading order as far as the tree has one. */
export function searchText(doc: Y.Doc): SearchText {
  const blocks = doc.getMap<Y.Map<unknown>>("blocks")
  const page = [...blocks.keys()].sort().find((id) => blocks.get(id)!.get("sys:flavour") === "affine:page")
  const seen = new Set<string>()
  const words: string[] = []
  const walk = (from: string): void => {
    const left = [from]
    while (left.length) {
      const id = left.pop()!
      const block = blocks.get(id)
      if (!block || seen.has(id)) continue
      seen.add(id)
      wordsOf(block, words)
      const children = block.get("sys:children")
      if (children instanceof Y.Array) for (const child of children.toArray().reverse()) left.push(child as string)
    }
  }
  if (page !== undefined) walk(page)
  for (const id of blocks.keys()) walk(id)
  const title = page === undefined ? undefined : blocks.get(page)!.get("prop:title")
  return {
    title: title instanceof Y.Text ? title.toString() : undefined,
    body: words.filter(Boolean).join("\n"),
    files: fileSources(doc),
  }
}
