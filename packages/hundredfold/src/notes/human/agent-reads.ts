/**
 * What an agent was given of a note, kept so that its save can be compared with it (`human_note_reads`, data-model.md), which
 * saves have been made against it, and how often an agent has saved. Nothing here is ever sent to anybody: a record can hold
 * words since removed.
 */
import type { Database } from "better-sqlite3"
import { createHash } from "node:crypto"
import type { NoteRead } from "./markdown/index.js"

export const READS_KEPT_MS = 7 * 24 * 60 * 60 * 1000
export const READS_KEPT_EACH = 50
/** FR-021: one agent on one note. */
export const SAVES_A_MINUTE = 30

const since = (ms: number): string => new Date(Date.now() - ms).toISOString()

/** Keeps the record under its revision, and drops what of this note is past being kept. */
export function keepRead(db: Database, noteId: string, read: NoteRead): void {
  db.prepare("INSERT OR REPLACE INTO human_note_reads (note_id, revision, blocks, at) VALUES (?, ?, ?, ?)")
    .run(noteId, read.revision, JSON.stringify(read), new Date().toISOString())
  db.prepare(`DELETE FROM human_note_reads WHERE note_id = @noteId AND (at < @oldest OR revision NOT IN
    (SELECT revision FROM human_note_reads WHERE note_id = @noteId ORDER BY at DESC, rowid DESC LIMIT @most))`)
    .run({ noteId, oldest: since(READS_KEPT_MS), most: READS_KEPT_EACH })
}

/** What was read, with the saves already made against it. */
export type HeldRead = NoteRead & { saved?: string[] }

export function heldRead(db: Database, noteId: string, revision: string): HeldRead | undefined {
  const blocks = db.prepare("SELECT blocks FROM human_note_reads WHERE note_id = ? AND revision = ? AND at >= ?")
    .pluck().get(noteId, revision, since(READS_KEPT_MS)) as string | undefined
  return blocks === undefined ? undefined : (JSON.parse(blocks) as HeldRead)
}

/** What one chat's save asks for, as one word: the same again against the same text is the same save, sent twice. */
export const saveOf = (sessionId: string, asked: ReadonlyArray<string | undefined>): string =>
  createHash("sha256").update(JSON.stringify([sessionId, ...asked])).digest("hex")

/**
 * Says which saves have been made against a record. It goes with the record: a chat given the same text again, after the
 * note came back to it, may make the same change again.
 */
export function noteSaves(db: Database, noteId: string, revision: string, saved: readonly string[]): void {
  db.prepare("UPDATE human_note_reads SET blocks = json_set(blocks, '$.saved', json(?)) WHERE note_id = ? AND revision = ?")
    .run(JSON.stringify(saved), noteId, revision)
}

/** When each agent's saves of the last minute were, by note. Gone with the process, as the minute soon is. */
const saves = new Map<string, number[]>()

/** Counts one save, or answers with the seconds to wait before another is taken. */
export function countSave(agent: string, noteId: string, now = Date.now()): number | undefined {
  for (const [key, times] of saves) if (times.at(-1)! <= now - 60_000) saves.delete(key)
  const key = JSON.stringify([agent, noteId])
  const recent = (saves.get(key) ?? []).filter((at) => at > now - 60_000)
  if (recent.length >= SAVES_A_MINUTE) return Math.max(1, Math.ceil((recent[0]! + 60_000 - now) / 1000))
  saves.set(key, [...recent, now])
  return undefined
}
