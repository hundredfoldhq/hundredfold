/**
 * The rows of people's notes: making one, what a list and a note's details say of it, and what is changed without opening
 * its document (specs/025-notes-canvas: data-model.md, contracts/gateway.md).
 *
 * Nothing here decides who may reach a note: a caller asks `access.ts` first, every time.
 */
import type { Database } from "better-sqlite3"
import { randomBytes } from "node:crypto"
import { getUserById } from "../../accounts/users.js"
import { isActiveOwner, operatorMode } from "../../calendar/operator-mode.js"
import { memberIdOf } from "../../work-items/member-identity.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import type { NoteAccess } from "./access.js"

/** What a list shows of a note's first lines. */
const PREVIEW_MAX = 200

export interface ListedNote {
  id: string
  title: string
  /** The owner's folder, "" at the top. */
  folder: string
  updatedAt: string
  preview: string
  hasCanvas: boolean
  /** What the reader may do. */
  role: "owner" | "editor" | "viewer"
  /** Whose it is, for a note shared with the reader. */
  owner?: { id: string; name: string }
  locked: boolean
  /** The company's agents cannot read it. */
  closedToAgents: boolean
  /** Set on the owner's own note while it sits in Deleted. */
  deletedAt: string | null
}

export interface NewNote {
  /** A person slot. */
  owner: string
  title: string
  folder: string
  /** Open to the company's agents, where it is not to be as the owner's new notes are. */
  open?: boolean
}

/** The operator's new notes are open to the company's agents, and everybody else's closed (FR-034). */
export function addNote(db: Database, { owner, title, folder, open = owner === OPERATOR_ASSIGNEE }: NewNote): string {
  const id = randomBytes(12).toString("base64url")
  const at = new Date().toISOString()
  db.prepare(`INSERT INTO human_notes (id, owner, title, folder, open_to_company, locked, created_at, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`)
    .run(id, owner, title, folder, Number(open), at, at, owner)
  return id
}

/** Says, in the transaction that makes the new note, that it is a copy which is not yet whole. */
export const markCopying = (db: Database, noteId: string): void =>
  void db.prepare("INSERT INTO human_note_copies (note_id) VALUES (?)").run(noteId)

export const markCopied = (db: Database, noteId: string): void =>
  void db.prepare("DELETE FROM human_note_copies WHERE note_id = ?").run(noteId)

/** Takes back a note whose document could not be made: nobody has been told of it. */
export function dropNewNote(db: Database, noteId: string): void {
  db.transaction(() => {
    db.prepare("DELETE FROM human_notes_fts WHERE rowid = (SELECT num FROM human_notes WHERE id = ?)").run(noteId)
    for (const table of ["human_note_docs", "human_note_updates"]) db.prepare(`DELETE FROM ${table} WHERE note_id = ?`).run(noteId)
    db.prepare("DELETE FROM human_notes WHERE id = ?").run(noteId)
  }).immediate()
}

/** Who a person's change is by: the account where there is one, since `@operator` is every owner until it is confirmed. */
export const writerOf = (slots: readonly string[]): string => slots.find((slot) => slot.startsWith("user:")) ?? slots[0]!

/** An account's own name, where it has one to show: an email address does not stand in for a name. */
function ownName(db: Database, userId: string): string | undefined {
  const user = getUserById(db, userId)
  const name = user?.displayName.trim()
  return name && name.toLowerCase() !== user!.email.toLowerCase() ? name : undefined
}

/** The account confirmed as the operator's, if one has been. */
function confirmedOperator(db: Database): string | undefined {
  const mode = operatorMode(db)
  return (mode.closed && mode.chosen) || undefined
}

/**
 * What a person slot, or an agent, is shown as, wherever Notes names one. Worked out each time and never kept, so a new
 * name shows on old changes too. Once one account is confirmed as the operator's, it and `@operator` are one person and
 * go by that account's name; `operatorName`, as configured, is for an account with none.
 */
export function nameOfWriter(db: Database, writer: string, operatorName: string): string {
  const confirmed = confirmedOperator(db)
  const userId = writer === OPERATOR_ASSIGNEE ? confirmed : memberIdOf(writer)
  if (userId === undefined) return writer === OPERATOR_ASSIGNEE ? operatorName : writer
  if (userId === confirmed) return ownName(db, userId) ?? (operatorName.trim() || "Operator")
  return getUserById(db, userId)?.displayName ?? "Somebody"
}

interface Row {
  id: string
  owner: string | null
  title: string
  folder: string
  updatedAt: string
  locked: number
  open: number
  deletedAt: string | null
  hasCanvas: number
  body: string | null
}

const ROWS = `SELECT n.id, n.owner, n.title, n.folder, n.updated_at AS updatedAt, n.locked, n.open_to_company AS open,
    n.deleted_at AS deletedAt, n.has_canvas AS hasCanvas, substr(f.body, 1, ${PREVIEW_MAX * 4}) AS body
  FROM human_notes n LEFT JOIN human_notes_fts f ON f.rowid = n.num
  WHERE n.purged_at IS NULL AND n.id IN (SELECT value FROM json_each(?))`

/** Counted in code points, so that no character is cut in half. A list runs this once for every note. */
const PREVIEW = new RegExp(`^[\\s\\S]{0,${PREVIEW_MAX}}`, "u")

// A single space is left as it is: putting one for each takes several times as long as the rest of a list's rows.
const previewOf = (body: string): string => PREVIEW.exec(body.replace(/\s{2,}|[^\S ]/g, " ").trim())![0]

const ROLES = { owner: "owner", edit: "editor", read: "viewer" } as const

/** Who an owner is, asked once for a whole list. */
function owners(db: Database, operatorName: string): (slot: string) => { name: string; opens: boolean } {
  const known = new Map<string, { name: string; opens: boolean }>()
  return (slot) => {
    let owner = known.get(slot)
    if (!owner) {
      const userId = memberIdOf(slot)
      const opens = userId === undefined ? slot === OPERATOR_ASSIGNEE : isActiveOwner(db, userId)
      owner = { name: nameOfWriter(db, slot, operatorName), opens }
      known.set(slot, owner)
    }
    return owner
  }
}

/** These notes as a list shows them, each with what `access.ts` said the reader may do with it. */
export function listedNotes(
  db: Database, reached: ReadonlyArray<{ id: string; access: Exclude<NoteAccess, "none"> }>, operatorName: string,
): ListedNote[] {
  const access = new Map(reached.map((one) => [one.id, one.access]))
  const owner = owners(db, operatorName)
  const rows = db.prepare(ROWS).all(JSON.stringify([...access.keys()])) as Row[]
  return rows.map((row) => {
    const role = ROLES[access.get(row.id)!]
    const theirs = row.owner === null ? undefined : owner(row.owner)
    return {
      id: row.id,
      title: row.title,
      folder: row.folder,
      updatedAt: row.updatedAt,
      preview: previewOf(row.body ?? ""),
      hasCanvas: row.hasCanvas === 1,
      role,
      ...(role !== "owner" && theirs ? { owner: { id: memberIdOf(row.owner!) ?? row.owner!, name: theirs.name } } : {}),
      locked: row.locked !== 0,
      closedToAgents: !(row.open === 1 && theirs?.opens),
      // Only the owner is ever given a deleted note.
      deletedAt: row.deletedAt,
    }
  })
}

export const storedTitle = (db: Database, noteId: string): unknown => db.prepare("SELECT title FROM human_notes WHERE id = ?").pluck().get(noteId)

export const setFolder = (db: Database, noteId: string, folder: string): void =>
  void db.prepare("UPDATE human_notes SET folder = ? WHERE id = ?").run(folder, noteId)

/**
 * False if there was nothing to do: it is deleted already. What was pressed for in it goes with it, so that it waits again
 * once it is restored (FR-048).
 */
export const markDeleted = (db: Database, noteId: string): boolean =>
  db.transaction(() => {
    const deleted = db.prepare("UPDATE human_notes SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL")
      .run(new Date().toISOString(), noteId).changes > 0
    if (deleted) db.prepare("DELETE FROM human_note_app_starts WHERE note_id = ?").run(noteId)
    return deleted
  }).immediate()

export const markRestored = (db: Database, noteId: string): boolean =>
  db.prepare("UPDATE human_notes SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL").run(noteId).changes > 0

export const isDeleted = (db: Database, noteId: string): boolean =>
  db.prepare("SELECT 1 FROM human_notes WHERE id = ? AND deleted_at IS NOT NULL").get(noteId) !== undefined

export interface NoteSettings {
  locked?: boolean
  openToCompany?: boolean
  departments?: string[]
}

export function writeSettings(db: Database, noteId: string, { locked, openToCompany, departments }: NoteSettings): void {
  db.transaction(() => {
    if (locked !== undefined) db.prepare("UPDATE human_notes SET locked = ? WHERE id = ?").run(Number(locked), noteId)
    if (openToCompany !== undefined) {
      db.prepare("UPDATE human_notes SET open_to_company = ? WHERE id = ?").run(Number(openToCompany), noteId)
    }
    if (departments === undefined) return
    db.prepare("DELETE FROM human_note_departments WHERE note_id = ?").run(noteId)
    const add = db.prepare("INSERT OR IGNORE INTO human_note_departments (note_id, department) VALUES (?, ?)")
    for (const department of departments) add.run(noteId, department)
  }).immediate()
}

export const departmentsOf = (db: Database, noteId: string): string[] =>
  db.prepare("SELECT department FROM human_note_departments WHERE note_id = ? ORDER BY department").pluck().all(noteId) as string[]

export interface Stop {
  employee: string
  by: string
  at: string
}

export const stopAgent = (db: Database, noteId: string, employee: string, by: string): void =>
  void db.prepare(`INSERT OR IGNORE INTO human_note_stops (note_id, employee, "by", at) VALUES (?, ?, ?, ?)`)
    .run(noteId, employee, by, new Date().toISOString())

export const letAgentBack = (db: Database, noteId: string, employee: string): void =>
  void db.prepare("DELETE FROM human_note_stops WHERE note_id = ? AND employee = ?").run(noteId, employee)

export const stopsOf = (db: Database, noteId: string, operatorName: string): Stop[] =>
  (db.prepare(`SELECT employee, "by", at FROM human_note_stops WHERE note_id = ? ORDER BY employee`).all(noteId) as Stop[])
    .map((stop) => ({ ...stop, by: nameOfWriter(db, stop.by, operatorName) }))

/* ── Who it is shared with ──────────────────────────────────────────────────── */

export type ShareRole = "read" | "edit"

export interface SharedWith {
  /** The account's id. */
  id: string
  name: string
  role: ShareRole
}

export const peopleOf = (db: Database, noteId: string, operatorName: string): SharedWith[] =>
  (db.prepare("SELECT person, role FROM human_note_people WHERE note_id = ? ORDER BY since, person").all(noteId) as
    { person: string; role: ShareRole }[])
    .map(({ person, role }) => ({ id: memberIdOf(person) ?? person, name: nameOfWriter(db, person, operatorName), role }))

/** False if the note is not shared with them. From when they have had it stays as it is. */
export const setRole = (db: Database, noteId: string, person: string, role: ShareRole): boolean =>
  db.prepare("UPDATE human_note_people SET role = ? WHERE note_id = ? AND person = ?").run(role, noteId, person).changes > 0

/** `since` is what `cut` gave: history is shown to them from then on. */
export const addPerson = (db: Database, noteId: string, person: string, role: ShareRole, since: string): void =>
  void db.prepare(`INSERT INTO human_note_people (note_id, person, role, since) VALUES (?, ?, ?, ?)
    ON CONFLICT (note_id, person) DO UPDATE SET role = excluded.role`).run(noteId, person, role, since)

/** False if there was nothing to take back. */
export const removePerson = (db: Database, noteId: string, person: string): boolean =>
  db.transaction(() => {
    db.prepare("DELETE FROM human_note_app_starts WHERE note_id = ? AND person = ?").run(noteId, person)
    return db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(noteId, person).changes > 0
  }).immediate()

/* ── Presses on Start ───────────────────────────────────────────────────────── */

export interface AppStart {
  app: string
  path: string
}

/** The newest of one person in one note; older ones are dropped. */
export const APP_STARTS_KEPT = 200

/** Keeps a press, or moves one already kept to `at`. Who may press is the caller's to have asked. */
export function keepAppStart(db: Database, noteId: string, person: string, { app, path }: AppStart, at: string): void {
  db.prepare(`INSERT INTO human_note_app_starts (note_id, person, app, path, at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (note_id, person, app, path) DO UPDATE SET at = excluded.at`).run(noteId, person, app, path, at)
  db.prepare(`DELETE FROM human_note_app_starts WHERE rowid IN (SELECT rowid FROM human_note_app_starts
    WHERE note_id = ? AND person = ? ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)`).run(noteId, person, APP_STARTS_KEPT)
}

/** One person's presses made since `since`, and no one else's. */
export const appStartsSince = (db: Database, noteId: string, person: string, since: string): AppStart[] =>
  db.prepare("SELECT app, path FROM human_note_app_starts WHERE note_id = ? AND person = ? AND at > ? ORDER BY at, rowid")
    .all(noteId, person, since) as AppStart[]
