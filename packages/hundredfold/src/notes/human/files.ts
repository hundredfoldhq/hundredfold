/**
 * The pictures and files kept with a note (specs/025-notes-canvas: FR-014, FR-032, T025): `<home>/human-notes/<note id>/<hash>`,
 * apart from the shared file store. Each note has its own copy of a file, and a file goes when its note's content goes.
 *
 * Three tables say what there is. `human_note_files` is the files. `human_note_sources` is every file the note has been
 * stored with, and whether it is in it now. `human_note_uploads` is who has uploaded a file the note has not been stored
 * with since: until then they alone are shown it.
 *
 * Nothing here decides who may reach a note: a caller asks `access.ts` first, every time.
 */
import type { Database } from "better-sqlite3"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { sniffImageMime } from "../../shared/tool-images.js"
import { createPrivateFile } from "../../shared/durable-write.js"
import { logger } from "../../shared/logger.js"
import { historyFrom } from "./access.js"
import { fileKey, sourceOfHash } from "./file-sources.js"

export const NOTE_FILE_MAX_BYTES = 25 * 1024 * 1024
/** How long an upload waits for its note to be stored with it. */
export const NOTE_UPLOAD_WAIT_MS = 24 * 60 * 60 * 1000
/** What one person may have waiting like that, over all notes. What a note holds in all has no limit. */
export const NOTE_WAITING_MAX = { files: 200, bytes: 500 * 1024 * 1024 }
const FOLDER = "human-notes"

/** A file as a page is told of it. */
export interface NoteFile {
  /** What a block names it by. */
  source: string
  name: string
  /** What its bytes are. */
  type: string
  size: number
}

export interface StoredFile extends NoteFile {
  path: string
}

/* ── Paths ──────────────────────────────────────────────────────────────────── */

const NOTE_ID = /^[A-Za-z0-9_-]{16}$/
const KEY = /^[0-9a-f]{64}$/

/** Paths are made of a checked id and a checked hash, and of nothing else anybody sent. */
function folderOf(home: string, noteId: string): string {
  if (!NOTE_ID.test(noteId)) throw new Error("Not a note's id")
  return path.join(home, FOLDER, noteId)
}

function pathOf(home: string, noteId: string, key: string): string {
  if (!KEY.test(key)) throw new Error("Not a file's hash")
  return path.join(folderOf(home, noteId), key)
}

/* ── Kinds ──────────────────────────────────────────────────────────────────── */

const isAvif = (bytes: Buffer): boolean => bytes.length >= 12 && /^ftypavi[fs]$/.test(bytes.toString("latin1", 4, 12))

/**
 * From the bytes, never from a name or from what anybody says of them. Only a plain picture is anything but
 * `application/octet-stream`: an SVG or a page can run what is in it.
 */
export const kindOf = (bytes: Buffer): string =>
  sniffImageMime(bytes) ?? (isAvif(bytes) ? "image/avif" : "application/octet-stream")

/** Whether a kind is shown in place. Everything else is sent as a download. */
export const isPicture = (type: string): boolean => type.startsWith("image/")

/* ── Storing and opening ────────────────────────────────────────────────────── */

const isLive = (db: Database, noteId: string): boolean =>
  db.prepare("SELECT 1 FROM human_notes WHERE id = ? AND purged_at IS NULL").get(noteId) !== undefined

/** The bytes under their real name, whole or not at all: they are written beside it and then given the name. */
function writeBytes(file: string, bytes: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  // One cut short by something other than the gateway is put right by uploading it again.
  if (fs.statSync(file, { throwIfNoEntry: false })?.size !== bytes.length) fs.rmSync(file, { force: true })
  createPrivateFile(file, bytes)
}

const inNote = (db: Database, noteId: string, key: string): boolean =>
  db.prepare("SELECT 1 FROM human_note_sources WHERE note_id = ? AND sha256 = ? AND present = 1").get(noteId, key) !== undefined

export interface Upload {
  noteId: string
  bytes: Buffer
  /** For the download's name only. */
  name: string
  /** The person slot of whoever sent it. */
  person: string
}

/** The person has as much waiting for a note as one may. The message is for them. */
export class WaitingFull extends Error {
  constructor() {
    super(`You have too much uploaded that is not in a note yet (at most ${NOTE_WAITING_MAX.files} files and `
      + `${NOTE_WAITING_MAX.bytes / 1024 / 1024} MB at a time). Put it in a note, or try again later: `
      + "an upload that never gets into a note goes after a day.")
  }
}

/** Throws if waiting for this file too would take `person` past what one may have. The same file again never does. */
function askRoom(db: Database, { noteId, person, bytes }: Upload, key: string, now: number): void {
  const size = bytes.length
  if (inNote(db, noteId, key)) return
  const waiting = db.prepare(`SELECT count(*) AS files, coalesce(sum(f.size), 0) AS bytes FROM human_note_uploads AS u
    JOIN human_note_files AS f ON f.note_id = u.note_id AND f.sha256 = u.sha256
    WHERE u.person = ? AND u.at > ? AND NOT (u.note_id = ? AND u.sha256 = ?)`)
    .get(person, new Date(now - NOTE_UPLOAD_WAIT_MS).toISOString(), noteId, key) as { files: number; bytes: number }
  if (waiting.files >= NOTE_WAITING_MAX.files || waiting.bytes + size > NOTE_WAITING_MAX.bytes) throw new WaitingFull()
}

/** Records that `person` waits to see this file in the note, unless the note is stored with it already. */
function awaitFile(db: Database, noteId: string, key: string, person: string, now: number): void {
  if (inNote(db, noteId, key)) return
  db.prepare("INSERT OR REPLACE INTO human_note_uploads (note_id, sha256, person, at) VALUES (?, ?, ?, ?)")
    .run(noteId, key, person, new Date(now).toISOString())
}

/** After a store that failed, as on a full disk: nothing of it stays. */
function dropUnnamed(db: Database, home: string, noteId: string, key: string): void {
  try {
    if (db.prepare("SELECT 1 FROM human_note_files WHERE note_id = ? AND sha256 = ?").get(noteId, key)) return
    fs.rmSync(pathOf(home, noteId, key), { force: true })
    fs.rmdirSync(folderOf(home, noteId))
  } catch {
    // The folder holds other files, or the database cannot be asked: the sweep takes what is left.
  }
}

/**
 * Stores an upload with its note, whole or not at all. Undefined for a note with no row, and for a purged one. Throws
 * `WaitingFull` past what one person may have waiting.
 */
export function storeNoteFile(db: Database, home: string, upload: Upload, now = Date.now()): NoteFile | undefined {
  const { noteId, bytes, name, person } = upload
  if (!isLive(db, noteId)) return undefined
  const hash = createHash("sha256").update(bytes).digest()
  const key = hash.toString("hex")
  const type = kindOf(bytes)
  askRoom(db, upload, key, now)
  let kept = name
  try {
    writeBytes(pathOf(home, noteId, key), bytes)
    db.transaction(() => {
      // The first name stays: the same bytes sent again must not rename the download for whoever has the file already.
      db.prepare("INSERT OR IGNORE INTO human_note_files (note_id, sha256, name, type, size) VALUES (?, ?, ?, ?, ?)")
        .run(noteId, key, name, type, bytes.length)
      kept = db.prepare("SELECT name FROM human_note_files WHERE note_id = ? AND sha256 = ?").pluck().get(noteId, key) as string
      awaitFile(db, noteId, key, person, now)
    }).immediate()
  } catch (error) {
    dropUnnamed(db, home, noteId, key)
    throw error
  }
  return { source: sourceOfHash(hash), name: kept, type, size: bytes.length }
}

/** A file of this note, whoever may have it. Undefined if the note has no such file, or its bytes are not whole. */
export function openNoteFile(db: Database, home: string, noteId: string, source: string): StoredFile | undefined {
  const key = fileKey(source)
  if (!key || !NOTE_ID.test(noteId)) return undefined
  const row = db.prepare("SELECT name, type, size FROM human_note_files WHERE note_id = ? AND sha256 = ?").get(noteId, key) as
    { name: string; type: string; size: number } | undefined
  if (!row) return undefined
  const file = pathOf(home, noteId, key)
  if (fs.statSync(file, { throwIfNoEntry: false })?.size !== row.size) {
    logger.error(`A file of note ${noteId} is missing or cut short on disk`)
    return undefined
  }
  return { source, ...row, path: file }
}

/** `writeBytes` for a file new to its note, without holding up the gateway while the disk takes it. */
async function writeAside(file: string, bytes: Buffer): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  // One that is there already holds the same bytes, named as it is for them.
  const handle = await fs.promises.open(file, "wx", 0o600).catch((error: unknown) => {
    if (codeOf(error) !== "EEXIST") throw error
  })
  if (!handle) return
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Gives a new note a file from elsewhere on this machine, listed as in it. False if those are not the bytes named. */
export async function addNoteFile(db: Database, home: string, noteId: string, { source, name, bytes }: { source: string; name: string; bytes: Buffer }): Promise<boolean> {
  const hash = createHash("sha256").update(bytes).digest()
  if (sourceOfHash(hash) !== source) return false
  const key = hash.toString("hex")
  db.transaction(() => {
    db.prepare("INSERT OR IGNORE INTO human_note_files (note_id, sha256, name, type, size) VALUES (?, ?, ?, ?, ?)")
      .run(noteId, key, name, kindOf(bytes), bytes.length)
    db.prepare("INSERT OR IGNORE INTO human_note_sources (note_id, sha256, present) VALUES (?, ?, 1)").run(noteId, key)
  }).immediate()
  await writeAside(pathOf(home, noteId, key), bytes)
  return true
}

/** Every file of this note whose bytes are all there, in the note now or not. */
export function wholeNoteFiles(db: Database, home: string, noteId: string): StoredFile[] {
  const sources = db.prepare("SELECT sha256 FROM human_note_files WHERE note_id = ? ORDER BY sha256").pluck().all(noteId) as string[]
  return sources.flatMap((key) => openNoteFile(db, home, noteId, sourceOfHash(Buffer.from(key, "hex"))) ?? [])
}

/** The name each file of this note was stored under, whether or not its bytes are still there. */
export function noteFileNames(db: Database, noteId: string): Record<string, string> {
  const rows = db.prepare("SELECT sha256, name FROM human_note_files WHERE note_id = ?").all(noteId) as Array<{ sha256: string; name: string }>
  return Object.fromEntries(rows.map(({ sha256, name }) => [sourceOfHash(Buffer.from(sha256, "hex")), name]))
}

export interface FileCopy {
  from: string
  to: string
  source: string
  /** Whoever copies it, who is shown it until the note is stored with it. */
  person: string
}

/**
 * Gives one note its own copy of another's file, for a block that was copied there. False if there is nothing to copy.
 * The caller has asked that the person may open the file where it is, and may edit where it goes. A copy waits as an
 * upload does, so this too throws `WaitingFull`.
 */
export function copyNoteFile(db: Database, home: string, { from, to, source, person }: FileCopy, now = Date.now()): boolean {
  const file = openNoteFile(db, home, from, source)
  return !!file && !!storeNoteFile(db, home, { noteId: to, bytes: fs.readFileSync(file.path), name: file.name, person }, now)
}

export interface NoteCopy {
  from: string
  /** A new note. */
  to: string
  sources: readonly string[]
}

/**
 * Gives a new note each of these files of another, listed as in it, under a second name where the disk has that and as a
 * copy where it does not. Nothing of them is an upload, so what one person may have waiting has no part in it. A source
 * the other note has no file for, such as a picture's address on the internet, is passed over.
 */
export async function copyNoteFiles(db: Database, home: string, { from, to, sources }: NoteCopy): Promise<void> {
  for (const source of sources) {
    // One whose bytes are not all there is left out, as it is not shown with the note either.
    const found = openNoteFile(db, home, from, source)
    if (!found) continue
    const key = fileKey(source)!
    // Listed before its bytes are there: a linked file has the original's time, which the sweep goes by for bytes no row names.
    db.transaction(() => {
      db.prepare("INSERT OR IGNORE INTO human_note_files (note_id, sha256, name, type, size) VALUES (?, ?, ?, ?, ?)")
        .run(to, key, found.name, found.type, found.size)
      db.prepare("INSERT OR IGNORE INTO human_note_sources (note_id, sha256, present) VALUES (?, ?, 1)").run(to, key)
    }).immediate()
    await fs.promises.mkdir(folderOf(home, to), { recursive: true, mode: 0o700 })
    await linkOrCopy(found.path, pathOf(home, to, key))
  }
}

/** How a disk says it cannot give one file two names: it has no such thing, it is another volume, or it has too many. */
const NO_LINK = new Set(["EXDEV", "EMLINK", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"])

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? ""

/**
 * The same bytes under a second name, which takes no space: a stored file is never written to again (`writeBytes`). A file
 * is named for its bytes, so one that is there already, as from an upload to the new note, is this one, and stays as it is.
 */
async function linkOrCopy(from: string, to: string): Promise<void> {
  await fs.promises.link(from, to)
    .catch((error: unknown) => {
      if (!NO_LINK.has(codeOf(error))) throw error
      return fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL)
    })
    .catch((error: unknown) => {
      // The original's can have gone since it was looked at, as with a purge, and is then left out like any that is not there.
      if (codeOf(error) !== "EEXIST" && codeOf(error) !== "ENOENT") throw error
    })
}

const NO_ROOM = new Set(["ENOSPC", "EDQUOT", "SQLITE_FULL"])

/** Whether this failed for want of room on the disk, as the file system or the database says it. */
export const isNoRoom = (error: unknown): boolean => NO_ROOM.has((error as { code?: string }).code ?? "")

/** What cannot be removed is left for the next sweep, and does not stop the rest of this one. */
function attempt(what: string, work: () => void): void {
  try {
    work()
  } catch (error) {
    logger.warn(`${what} was not removed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** For a purged note: its files, and everything said of them. */
export function removeNoteFiles(db: Database, home: string, noteId: string): void {
  db.transaction(() => {
    for (const table of ["human_note_files", "human_note_sources", "human_note_uploads"]) {
      db.prepare(`DELETE FROM ${table} WHERE note_id = ?`).run(noteId)
    }
  }).immediate()
  if (NOTE_ID.test(noteId)) fs.rmSync(folderOf(home, noteId), { recursive: true, force: true })
}

/* ── Which files a note has ─────────────────────────────────────────────────── */

/**
 * The one place that records which files a note has. Whoever stores a note calls it with what `fileSources` says of the
 * document. `writeParts` does, with the words for search, so the record can be as far behind the stored note as they are.
 * Whatever is about to give somebody access brings it up to date first: `recordFiles` of the live note.
 */
export function recordNoteFiles(db: Database, noteId: string, sources: readonly string[]): void {
  const keys = [...new Set(sources.flatMap((source) => fileKey(source) ?? []))].sort()
  db.transaction(() => {
    if (filesNow(db, noteId).join() === keys.join()) return
    db.prepare("UPDATE human_note_sources SET present = 0 WHERE note_id = ?").run(noteId)
    const put = db.prepare(`INSERT INTO human_note_sources (note_id, sha256, present) VALUES (?, ?, 1)
      ON CONFLICT (note_id, sha256) DO UPDATE SET present = 1`)
    for (const key of keys) put.run(noteId, key)
    db.prepare(`DELETE FROM human_note_uploads WHERE note_id = ? AND sha256 IN
      (SELECT sha256 FROM human_note_sources WHERE note_id = ? AND present = 1)`).run(noteId, noteId)
  }).immediate()
}

/** The hashes of the files the note is recorded as having now. */
export function filesNow(db: Database, noteId: string): string[] {
  return db.prepare("SELECT sha256 FROM human_note_sources WHERE note_id = ? AND present = 1 ORDER BY sha256")
    .pluck().all(noteId) as string[]
}

/** Whether a version these people may see holds the file: each version says which it holds. */
export function inAVisibleVersion(db: Database, noteId: string, source: string, slots: readonly string[]): boolean {
  const key = fileKey(source)
  const since = historyFrom(db, slots, noteId)
  if (!key || since === undefined) return false
  return db.prepare(`SELECT 1 FROM human_note_versions v, json_each(v.files) f
    WHERE v.note_id = ? AND v.at >= ? AND f.value = ?`).get(noteId, since, key) !== undefined
}

/**
 * Which of a note's files somebody who may read it is given: one that is in the note now, one they have uploaded and the
 * note has not been stored with yet, and one in a version they may see.
 */
export function fileInReach(db: Database, noteId: string, source: string, slots: readonly string[], now = Date.now()): boolean {
  const key = fileKey(source)
  if (!key) return false
  if (db.prepare("SELECT 1 FROM human_note_sources WHERE note_id = ? AND sha256 = ? AND present = 1").get(noteId, key)) return true
  const awaited = db.prepare(`SELECT 1 FROM human_note_uploads WHERE note_id = ? AND sha256 = ? AND at > ?
    AND person IN (SELECT value FROM json_each(?))`)
    .get(noteId, key, new Date(now - NOTE_UPLOAD_WAIT_MS).toISOString(), JSON.stringify(slots))
  return awaited !== undefined || inAVisibleVersion(db, noteId, source, slots)
}

/* ── What goes by itself ────────────────────────────────────────────────────── */

const entriesOf = (folder: string): string[] => {
  try {
    return fs.readdirSync(folder)
  } catch {
    return []
  }
}

/**
 * Uploads no note was ever stored with, once they have waited long enough. A note whose words are still to be read
 * (`words_behind`, live-store.ts) may hold a file nothing has recorded yet, so none of its files go.
 */
function dropUnused(db: Database, home: string, before: string): void {
  db.prepare("DELETE FROM human_note_uploads WHERE at <= ?").run(before)
  const unused = db.prepare(`SELECT note_id AS noteId, sha256 AS key FROM human_note_files AS f
    WHERE NOT EXISTS (SELECT 1 FROM human_notes n WHERE n.id = f.note_id AND n.words_behind = 1)
      AND NOT EXISTS (SELECT 1 FROM human_note_sources s WHERE s.note_id = f.note_id AND s.sha256 = f.sha256)
      AND NOT EXISTS (SELECT 1 FROM human_note_uploads u WHERE u.note_id = f.note_id AND u.sha256 = f.sha256)
      AND NOT EXISTS (SELECT 1 FROM human_note_versions v, json_each(v.files) held
        WHERE v.note_id = f.note_id AND held.value = f.sha256)`)
    .all() as Array<{ noteId: string; key: string }>
  const forget = db.prepare("DELETE FROM human_note_files WHERE note_id = ? AND sha256 = ?")
  for (const { noteId, key } of unused) {
    forget.run(noteId, key)
    attempt(`A file of note ${noteId}`, () => fs.rmSync(pathOf(home, noteId, key), { force: true }))
  }
}

/** What a gateway that was killed part way left in a note's folder: a half written file, or bytes no row names. */
function dropLeftovers(db: Database, home: string, noteId: string, before: number): void {
  const named = new Set(db.prepare("SELECT sha256 FROM human_note_files WHERE note_id = ?").pluck().all(noteId) as string[])
  for (const name of entriesOf(folderOf(home, noteId))) {
    const file = path.join(folderOf(home, noteId), name)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!named.has(name) && stat?.isFile() && stat.mtimeMs <= before) {
      attempt(`A leftover of note ${noteId}`, () => fs.rmSync(file, { force: true }))
    }
  }
}

/**
 * Removes the files of purged notes, uploads that never got into a note, and leftovers. A folder whose note has no row at
 * all is left alone: it is not this database's to judge.
 */
export function sweepNoteFiles(db: Database, home: string, now = Date.now()): void {
  const before = now - NOTE_UPLOAD_WAIT_MS
  dropUnused(db, home, new Date(before).toISOString())
  const purged = db.prepare("SELECT purged_at IS NOT NULL FROM human_notes WHERE id = ?").pluck()
  for (const noteId of entriesOf(path.join(home, FOLDER))) {
    const gone = NOTE_ID.test(noteId) ? purged.get(noteId) as number | undefined : undefined
    if (gone === 1) attempt(`The files of note ${noteId}`, () => removeNoteFiles(db, home, noteId))
    else if (gone === 0) dropLeftovers(db, home, noteId, before)
  }
}
