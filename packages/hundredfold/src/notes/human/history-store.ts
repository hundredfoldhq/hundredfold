/**
 * A note's history in the database (specs/025-notes-canvas/data-model.md "History"): its changes and their records, its
 * versions, late words still to be given back, and what is dropped when. Records and versions are packed by the helper and
 * never read here.
 */
import { randomBytes } from "node:crypto"
import { deflateRawSync } from "node:zlib"
import type { Database } from "better-sqlite3"
import type { Span } from "./change-types.js"
import type { Kept, Traced } from "./helper-protocol.js"
import type { Retracted } from "./live-reported.js"
import type { Author, ChangeEntry, Returned, Unplaced, VersionEntry } from "./live-types.js"
import { FORMAT, partsOf, TAKEN_OUT } from "./record-codec.js"

/** What the history keeps: `repair` and `late` are the gateway's own writes, never listed and never undone. */
export type Kind = "edit" | "undo" | "restore" | "made" | "repair" | "late"

const KEEP_MS = 90 * 24 * 60 * 60_000
const KEEP_VERSIONS = 50

export interface ChangeHeader {
  id: string
  /** Nobody for the gateway's own mending. */
  by: Author | undefined
  kind: Kind
  startedAt: string
}

/** A change, or the next part of one, to be written with what it recorded. */
export interface HistoryWrite extends Partial<Omit<Kept, "blocks" | "shown">> {
  change: ChangeHeader
  blocks: string[]
  shown: boolean
  /** Set where the change is over with this write, as one made by code is. */
  endedAt?: string
  /** The change this one takes back. */
  undoes?: string
  /** No record could be made of this, or of an earlier part of the same change. */
  lost?: boolean
  /** The version that holds the note as it was before what could not be recorded. */
  version?: string
  /** That version, where it is to be kept with this write. */
  before?: StoredVersion
}

/** The note as it is stored, to be kept as a version. */
export interface StoredVersion {
  id: string
  at: string
  state: Uint8Array
  parts: number[]
  files: string[]
}

export function storedVersion(parts: readonly Uint8Array[], files: string[]): StoredVersion {
  return {
    id: newId(), at: new Date().toISOString(), state: deflateRawSync(Buffer.concat(parts), { level: 1 }),
    parts: parts.map((part) => part.length), files,
  }
}

export const newId = (): string => randomBytes(12).toString("base64url")

const bytes = (data: Uint8Array): Buffer => Buffer.from(data.buffer, data.byteOffset, data.byteLength)

const listed = ({ by, kind, shown }: { by: Author | undefined; kind: Kind; shown: boolean }): number =>
  Number(shown && by !== undefined && kind !== "repair" && kind !== "late")

/** How an author is stored: a person, or an agent's name and its chat, or nobody. */
function stored(by: Author | undefined): [string, string | null] {
  if (!by) return ["nobody", null]
  return "person" in by ? [by.person, null] : [by.agent ?? "unrecorded", by.sessionId]
}

export function authorOf(by: string, sessionId: string | null): Author | undefined {
  if (sessionId !== null) return { agent: by === "unrecorded" ? null : by, sessionId }
  return by === "nobody" ? undefined : { person: by }
}

/**
 * What `blocks` holds of a change: the ids of its blocks, and where what is no line among them was told apart, `[]` and
 * each of those again as `[id]`, which no block's id can be taken for. A change recorded before that was told has neither.
 */
type Stored = string | [] | [string]

const marked = (blocks: string[], things: string[] | undefined): Stored[] =>
  things ? [...blocks, [], ...things.map((id): [string] => [id])] : blocks

function unmarked(stored: Stored[]): { blocks: string[]; things?: string[] } {
  const blocks = stored.filter((one) => typeof one === "string")
  const told = stored.filter((one) => typeof one !== "string")
  return { blocks, ...(told.length && { things: told.flat() }) }
}

/**
 * The blocks of a change as they are, with those of a further part of it. `written` are lines that part found words in:
 * they are lines, though an earlier part told them as none while they were empty.
 */
function together(held: string | undefined, more: Stored[], written: readonly string[] = []): string {
  const before = held ? (JSON.parse(held) as Stored[]) : []
  const all = [...before.filter((one) => typeof one === "string" || !written.includes(one[0]!)), ...more]
  return JSON.stringify([...new Map(all.map((one) => [JSON.stringify(one), one])).values()])
}

/** The row of the change itself. */
function writeHeader(db: Database, noteId: string, write: HistoryWrite): void {
  const { change, blocks, shown, endedAt, undoes = null, version = null, effect = 0, things, written } = write
  const held = db.prepare("SELECT blocks, shown FROM human_note_changes WHERE id = ?").get(change.id) as
    | { blocks: string; shown: number }
    | undefined
  const listIt = listed({ by: change.by, kind: change.kind, shown })
  if (held) {
    db.prepare(`UPDATE human_note_changes SET blocks = ?, shown = ?, ended_at = coalesce(?, ended_at),
      version_id = coalesce(version_id, ?), effect = effect | ? WHERE id = ?`)
      .run(together(held.blocks, marked(blocks, things), written), held.shown || listIt, endedAt ?? null, version, effect, change.id)
  } else {
    db.prepare(`INSERT INTO human_note_changes
      (id, note_id, "by", session_id, started_at, ended_at, kind, blocks, shown, version_id, undoes, effect)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(change.id, noteId, ...stored(change.by), change.startedAt, endedAt ?? null, change.kind,
        together(undefined, marked(blocks, things)), listIt, version, undoes, effect)
  }
}

/**
 * `by` takes `target` back. Where `target` was itself an undo, what that had taken back is in effect again, what that one
 * had, out of it, and so on down.
 */
function takeBack(db: Database, target: string, by: string): void {
  const mark = db.prepare("UPDATE human_note_changes SET undone_by = ? WHERE id = ?")
  const under = db.prepare("SELECT undoes FROM human_note_changes WHERE id = ?").pluck()
  let standing: string | null = by
  for (let id: string | null = target; id; ) {
    mark.run(standing, id)
    const next = under.get(id) as string | null | undefined
    standing = standing === null ? id : null
    id = next ?? null
  }
}

/** The undo that has taken this change back, while that stands. */
export const undoneBy = (db: Database, changeId: string): string | undefined =>
  (db.prepare("SELECT undone_by FROM human_note_changes WHERE id = ?").pluck().get(changeId) as string | null) ?? undefined

function writeChange(db: Database, noteId: string, write: HistoryWrite): void {
  const { change, undoes, record, trace, size, lost, before } = write
  if (before) addVersion(db, noteId, before)
  writeHeader(db, noteId, write)
  if (record && trace) {
    // The mark of what is missing stands where the newest of it happened: an undo of anything before that reads it.
    if (lost) db.prepare("DELETE FROM human_note_records WHERE change_id = ? AND substr(record, 1, 1) = x'00'").run(change.id)
    db.prepare("INSERT INTO human_note_records (num, note_id, change_id, size, trace, record) VALUES (?, ?, ?, ?, ?, ?)")
      .run(null, noteId, change.id, size, bytes(trace), bytes(record))
  }
  if (undoes) takeBack(db, undoes, change.id)
}

/** Inside the caller's transaction, with the updates these belong to. */
export function writeHistory(db: Database, noteId: string, writes: HistoryWrite[], unplaced: Unplaced[]): void {
  for (const write of writes) writeChange(db, noteId, write)
  if (!unplaced.length) return
  // Under the id the page was told, by which it is dismissed.
  const insert = db.prepare(`INSERT INTO human_note_unplaced
    (id, note_id, person, session_id, block, text, typist_known, units, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const at = new Date().toISOString()
  for (const { id = newId(), by, block, text, unknownTypist, units = [] } of unplaced) {
    insert.run(id, noteId, ...stored(by), block, text, unknownTypist ? 0 : 1, JSON.stringify(units), at)
  }
}

/** Inside the caller's transaction: what is left of each report, and those with nothing left. */
export function retractUnplaced(db: Database, noteId: string, retracted: readonly Retracted[]): void {
  for (const { id, text, units } of retracted) {
    if (text) db.prepare("UPDATE human_note_unplaced SET text = ?, units = ? WHERE id = ? AND note_id = ?").run(text, JSON.stringify(units), id, noteId)
    else db.prepare("DELETE FROM human_note_unplaced WHERE id = ? AND note_id = ?").run(id, noteId)
  }
}

/**
 * Ends a change. With `whole`, the record of all of it takes the place of what its updates left, where the last of them
 * stood in the order, and remembers where the first did.
 */
export function endChange(db: Database, changeId: string, endedAt: string, whole?: Kept): void {
  db.transaction(() => {
    const held = db.prepare("SELECT note_id, kind, blocks, shown, \"by\", session_id FROM human_note_changes WHERE id = ?")
      .get(changeId) as { note_id: string; kind: Kind; blocks: string; shown: number; by: string; session_id: string | null } | undefined
    if (!held) return
    db.prepare("UPDATE human_note_changes SET ended_at = ? WHERE id = ?").run(endedAt, changeId)
    const { first, last } = db.prepare(`SELECT min(coalesce(since, num)) AS first, max(num) AS last
      FROM human_note_records WHERE change_id = ?`).get(changeId) as { first: number | null; last: number | null }
    if (!whole || last === null) return
    db.prepare("DELETE FROM human_note_records WHERE change_id = ?").run(changeId)
    db.prepare("INSERT INTO human_note_records (num, note_id, change_id, size, trace, record, since) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(last, held.note_id, changeId, whole.size, bytes(whole.trace), bytes(whole.record), first)
    const by = authorOf(held.by, held.session_id)
    db.prepare("UPDATE human_note_changes SET blocks = ?, shown = ?, effect = effect | ? WHERE id = ?")
      .run(together(held.blocks, marked(whole.blocks, whole.things), whole.written), listed({ by, kind: held.kind, shown: whole.shown }), whole.effect, changeId)
  }).immediate()
}

/** Changes left open by a process that stopped: they end as they are. */
export function endStale(db: Database, noteId: string): void {
  db.prepare("UPDATE human_note_changes SET ended_at = ? WHERE note_id = ? AND ended_at IS NULL")
    .run(new Date().toISOString(), noteId)
}

/** The latest of when the note's changes started and when its versions are of, for what must come after all of them. */
export const lastMade = (db: Database, noteId: string): string | undefined =>
  (db.prepare(`SELECT max(at) FROM (SELECT max(started_at) AS at FROM human_note_changes WHERE note_id = ?
    UNION ALL SELECT max(at) FROM human_note_versions WHERE note_id = ?)`).pluck().get(noteId, noteId) as string | null) ?? undefined

/** The newest version from before the change began that a reader with this `since` may see. */
export const versionBefore = (db: Database, noteId: string, changeId: string, since: string): string | undefined =>
  db.prepare(`SELECT v.id FROM human_note_versions v JOIN human_note_changes c ON c.id = ? AND c.note_id = v.note_id
    WHERE v.note_id = ? AND v.at <= c.started_at AND v.at >= ? ORDER BY v.at DESC, v.rowid DESC LIMIT 1`)
    .pluck().get(changeId, noteId, since) as string | undefined

/** What late words read of the changes kept, oldest first. */
export function traces(db: Database, noteId: string): Traced[] {
  const rows = db.prepare(`SELECT r.trace, c."by", c.session_id, c.kind FROM human_note_records r
    JOIN human_note_changes c ON c.id = r.change_id WHERE r.note_id = ? ORDER BY r.num`).all(noteId) as
    { trace: Buffer; by: string; session_id: string | null; kind: Kind }[]
  return rows.map((row) => ({
    trace: row.trace,
    by: authorOf(row.by, row.session_id),
    ...((row.kind === "undo" || row.kind === "restore") && { restores: true as const }),
  }))
}

export interface ChangeRow {
  id: string
  by: Author | undefined
  kind: Kind
  startedAt: string
  shown: boolean
}

/** A change of this note that the history lists to a reader with this `since`. */
export function listedChange(db: Database, noteId: string, changeId: string, since: string): ChangeRow | undefined {
  const row = db.prepare(`SELECT "by", session_id, kind, started_at, shown FROM human_note_changes
    WHERE id = ? AND note_id = ? AND shown = 1 AND started_at >= ?`).get(changeId, noteId, since) as
    { by: string; session_id: string | null; kind: Kind; started_at: string; shown: number } | undefined
  if (!row) return undefined
  return { id: changeId, by: authorOf(row.by, row.session_id), kind: row.kind, startedAt: row.started_at, shown: true }
}

export function listChanges(db: Database, noteId: string, since: string): ChangeEntry[] {
  // Recorded: there are records, and none of a shape this gateway does not know.
  const rows = db.prepare(`SELECT c.*, coalesce(
      (SELECT min(substr(r.record, 1, 1) = ?) FROM human_note_records r WHERE r.change_id = c.id), 0) AS recorded,
      (SELECT v.id FROM human_note_versions v WHERE v.id = c.version_id AND v.at >= ?) AS version
    FROM human_note_changes c WHERE c.note_id = ? AND c.shown = 1 AND c.started_at >= ? ORDER BY c.started_at, c.rowid`)
    .all(Buffer.of(FORMAT), since, noteId, since) as Record<string, unknown>[]
  return rows.map((row) => ({
    ...(row.kind === "edit" && row.effect === TAKEN_OUT && { removedOnly: true as const }),
    id: row.id as string,
    by: row.by as string,
    sessionId: row.session_id as string | null,
    startedAt: row.started_at as string,
    endedAt: row.ended_at as string | null,
    kind: row.kind as ChangeEntry["kind"],
    ...unmarked(JSON.parse(row.blocks as string) as Stored[]),
    undoneBy: row.undone_by as string | null,
    undoable: !!row.recorded,
    version: row.version as string | null,
  }))
}

export interface UndoRows {
  /** The records of the change, newest first. */
  target: Buffer[]
  /** Every other record made since the first of them, oldest first. */
  later: Buffer[]
  /** The traces of those made before, which say what had been copied by then. */
  earlier: Buffer[]
}

/**
 * What an undo of the change reads. `size` is what it all takes unpacked, which is asked before any of it is read.
 * `missing`: one of the later records cannot be had, with the version kept before that, if this reader may see one.
 * Nothing where the change's own record cannot be had.
 */
export function undoRows(db: Database, noteId: string, changeId: string, since: string):
  { size: number; read(): UndoRows } | { missing: string | null } | undefined {
  const known = Buffer.of(FORMAT)
  const own = db.prepare(`SELECT min(coalesce(since, num)) AS first, min(substr(record, 1, 1) = ?) AS readable
    FROM human_note_records WHERE change_id = ? AND note_id = ?`).get(known, changeId, noteId) as
    { first: number | null; readable: number | null }
  const { first } = own
  if (first === null || !own.readable) return undefined
  const gap = db.prepare(`SELECT (SELECT v.id FROM human_note_versions v WHERE v.id = c.version_id AND v.at >= ?) AS version
    FROM human_note_records r JOIN human_note_changes c ON c.id = r.change_id
    WHERE r.note_id = ? AND r.num >= ? AND substr(r.record, 1, 1) != ? ORDER BY r.num LIMIT 1`)
    .get(since, noteId, first, known) as { version: string | null } | undefined
  if (gap) return { missing: gap.version }
  const size = db.prepare("SELECT total(size) FROM human_note_records WHERE note_id = ? AND num >= ?")
    .pluck().get(noteId, first) as number
  const records = (where: string, order: string): Buffer[] => db.prepare(
    `SELECT record FROM human_note_records WHERE note_id = ? AND num >= ? AND change_id ${where} ? ORDER BY num ${order}`)
    .pluck().all(noteId, first, changeId) as Buffer[]
  const earlier = (): Buffer[] => db.prepare("SELECT trace FROM human_note_records WHERE note_id = ? AND num < ?")
    .pluck().all(noteId, first) as Buffer[]
  return { size, read: () => ({ target: records("=", "DESC"), later: records("!=", "ASC"), earlier: earlier() }) }
}

/** Whether a change is more than one record: left by a stop, or the taking back of one that was. */
export const inParts = (db: Database, changeId: string): boolean =>
  (db.prepare("SELECT count(*) FROM human_note_records WHERE change_id = ?").pluck().get(changeId) as number) > 1

type NewVersion = Partial<StoredVersion> & Pick<StoredVersion, "at" | "state" | "files">

/** Nothing is kept of a note that is purged, which may have happened while the version was made. */
export function addVersion(
  db: Database, noteId: string, { id = newId(), at, state, parts, files }: NewVersion,
): string | undefined {
  const added = db.prepare(`INSERT INTO human_note_versions (id, note_id, at, state, parts, files)
    SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM human_notes WHERE id = ? AND purged_at IS NULL)`)
    .run(id, noteId, at, bytes(state), parts ? JSON.stringify(parts) : null, JSON.stringify(files), noteId).changes
  return added ? id : undefined
}

export function dropVersion(db: Database, noteId: string, versionId: string): void {
  db.prepare("DELETE FROM human_note_versions WHERE id = ? AND note_id = ?").run(versionId, noteId)
}

export function listVersions(db: Database, noteId: string, since: string): VersionEntry[] {
  return db.prepare("SELECT id, at FROM human_note_versions WHERE note_id = ? AND at >= ? ORDER BY at, rowid")
    .all(noteId, since) as VersionEntry[]
}

export interface VersionState {
  state: Buffer
  /** As `StoredVersion.parts`, for a version made of the stored bytes. */
  parts?: number[]
}

/** A version of this note that a reader with this `since` may see, packed. */
export function versionState(db: Database, noteId: string, versionId: string, since: string): VersionState | undefined {
  const row = db.prepare("SELECT state, parts FROM human_note_versions WHERE id = ? AND note_id = ? AND at >= ?")
    .get(versionId, noteId, since) as { state: Buffer; parts: string | null } | undefined
  return row && { state: row.state, ...(row.parts !== null && { parts: JSON.parse(row.parts) as number[] }) }
}

/** When the newest version was kept, and whether the note has changed since: since it was made, if there is none. */
export function versionsAt(db: Database, noteId: string): { at?: number; changed: boolean } {
  const note = db.prepare("SELECT created_at, updated_at FROM human_notes WHERE id = ?").get(noteId) as
    | { created_at: string; updated_at: string }
    | undefined
  const newest = db.prepare("SELECT max(at) FROM human_note_versions WHERE note_id = ?").pluck().get(noteId) as string | null
  if (!note) return { changed: false }
  if (newest === null) return { changed: note.updated_at > note.created_at }
  return { at: Date.parse(newest), changed: note.updated_at > newest }
}

/**
 * Which of somebody's rows are there for them: what they are known to have typed whenever that was, and what is only put
 * down to them from their `since` on, as the rest of the note's past is. It takes the person, session and `since`.
 */
const THEIRS = "person = ? AND session_id IS ? AND (typist_known = 1 OR at >= ?)"

/** Every report of the note's that stands, with the ids of its characters. */
export function reportsOf(db: Database, noteId: string): { id: string; person: string; text: string; units: Span[] }[] {
  const rows = db.prepare("SELECT id, person, text, units FROM human_note_unplaced WHERE note_id = ? ORDER BY at, rowid")
    .all(noteId) as { id: string; person: string; text: string; units: string }[]
  return rows.map((row) => ({ ...row, units: JSON.parse(row.units) as Span[] }))
}

export function unplacedFor(db: Database, noteId: string, by: Author, since: string): Returned[] {
  return db.prepare(`SELECT id, block, text, at FROM human_note_unplaced
    WHERE note_id = ? AND ${THEIRS} ORDER BY at, rowid`).all(noteId, ...stored(by), since) as Returned[]
}

export function dismissUnplaced(db: Database, noteId: string, id: string, by: Author, since: string): boolean {
  return db.prepare(`DELETE FROM human_note_unplaced WHERE id = ? AND note_id = ? AND ${THEIRS}`)
    .run(id, noteId, ...stored(by), since).changes > 0
}

export const documentNumber = (db: Database, noteId: string): number =>
  (db.prepare("SELECT doc_number FROM human_notes WHERE id = ?").pluck().get(noteId) as number | undefined) ?? 0

/**
 * Puts a version in place of what is stored of a note that cannot be opened, keeping what was there aside, and gives the
 * note a new document number. In one transaction, with whatever `too` writes.
 */
export function replaceStored(db: Database, noteId: string, version: VersionState, restored: HistoryWrite, too?: () => void): void {
  const [state, ...log] = partsOf(version.state, version.parts)
  const at = new Date().toISOString()
  db.transaction(() => {
    const parts = [
      ...db.prepare("SELECT state FROM human_note_docs WHERE note_id = ?").pluck().all(noteId) as Buffer[],
      ...db.prepare("SELECT data FROM human_note_updates WHERE note_id = ? ORDER BY seq").pluck().all(noteId) as Buffer[],
    ]
    const keep = db.prepare("INSERT INTO human_note_replaced (note_id, at, part, data) VALUES (?, ?, ?, ?)")
    parts.forEach((data, part) => keep.run(noteId, at, part, data))
    db.prepare("INSERT OR REPLACE INTO human_note_docs (note_id, state) VALUES (?, ?)").run(noteId, state)
    db.prepare("DELETE FROM human_note_updates WHERE note_id = ?").run(noteId)
    const update = db.prepare("INSERT INTO human_note_updates (note_id, seq, data) VALUES (?, ?, ?)")
    log.forEach((data, i) => update.run(noteId, i + 1, bytes(data)))
    db.prepare("UPDATE human_notes SET doc_number = doc_number + 1, words_behind = 1, updated_at = ?, updated_by = ? WHERE id = ?")
      .run(at, stored(restored.change.by)[0], noteId)
    too?.()
    writeHistory(db, noteId, [restored], [])
  }).immediate()
}

/**
 * Drops what is past its time: changes and versions after 90 days, but for each note's newest 50 versions. A change past
 * its time is listed no more, and the records of it that an undo of a newer change reads are kept until that one goes:
 * what is undone is never undone without a record made since.
 */
export function sweepHistory(db: Database, now = Date.now()): void {
  const before = new Date(now - KEEP_MS).toISOString()
  const old = "SELECT id FROM human_note_changes WHERE coalesce(ended_at, started_at) < ?"
  db.transaction(() => {
    db.prepare("UPDATE human_note_changes SET shown = 0 WHERE coalesce(ended_at, started_at) < ?").run(before)
    db.prepare(`WITH needed AS MATERIALIZED (
        SELECT r.note_id, min(coalesce(r.since, r.num)) AS first FROM human_note_records r
        JOIN human_note_changes c ON c.id = r.change_id WHERE coalesce(c.ended_at, c.started_at) >= ? GROUP BY r.note_id
      )
      DELETE FROM human_note_records WHERE change_id IN (${old})
        AND num < coalesce((SELECT first FROM needed WHERE needed.note_id = human_note_records.note_id), 9223372036854775807)`)
      .run(before, before)
    db.prepare(`DELETE FROM human_note_changes WHERE coalesce(ended_at, started_at) < ?
      AND NOT EXISTS (SELECT 1 FROM human_note_records r WHERE r.change_id = human_note_changes.id)`).run(before)
    db.prepare(`DELETE FROM human_note_versions WHERE at < ? AND id IN (SELECT id FROM (
      SELECT id, row_number() OVER (PARTITION BY note_id ORDER BY at DESC, rowid DESC) AS age FROM human_note_versions
    ) WHERE age > ?)`).run(before, KEEP_VERSIONS)
    db.prepare("DELETE FROM human_note_replaced WHERE at < ?").run(before)
  }).immediate()
}

/** A purged note's history goes with its content. */
export function purgeHistory(db: Database, noteId: string): void {
  db.transaction(() => {
    for (const table of ["changes", "records", "versions", "unplaced", "replaced"]) {
      db.prepare(`DELETE FROM human_note_${table} WHERE note_id = ?`).run(noteId)
    }
  }).immediate()
}
