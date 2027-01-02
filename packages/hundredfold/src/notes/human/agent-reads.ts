/**
 * What an agent was given of a note, kept so that its save can be compared with it (`human_note_reads`, data-model.md), which
 * saves have been made against it, and how often an agent has saved. Nothing here is ever sent to anybody: a record can hold
 * words since removed.
 */
import type { Database } from "better-sqlite3"
import { createHash } from "node:crypto"
import type { AgentRead } from "./helper-works.js"

export const READS_KEPT_MS = 7 * 24 * 60 * 60 * 1000
export const READS_KEPT_EACH = 50
/** FR-021: one agent on one note. */
export const SAVES_A_MINUTE = 30

const since = (ms: number): string => new Date(Date.now() - ms).toISOString()

/**
 * A record is of one text, which is what the revision stands for, and every chat given that text shares it. What differs
 * by chat is kept by chat: the title it was last given with the text, which the revision does not cover, and the saves it
 * has made against it.
 */
export type HeldRead = Omit<AgentRead, "text"> & {
  /** Chat to the title it was given. */
  given?: Record<string, string>
  /** A save that was made, as `saveOf` names it, to the chat that made it. */
  saved?: Record<string, string>
}

export function heldRead(db: Database, noteId: string, revision: string): HeldRead | undefined {
  const blocks = db.prepare("SELECT blocks FROM human_note_reads WHERE note_id = ? AND revision = ? AND at >= ?")
    .pluck().get(noteId, revision, since(READS_KEPT_MS)) as string | undefined
  return blocks === undefined ? undefined : (JSON.parse(blocks) as HeldRead)
}

interface Keeping {
  sessionId: string
  read: AgentRead
  /**
   * Set where the chat is answered for a save, not reading: that save stays on the record. A chat that reads the text
   * again may make its saves against it again, since the note came back to it.
   */
  save?: string
}

/** Keeps the record under its revision, and drops what of this note is past being kept. */
export function keepRead(db: Database, noteId: string, { sessionId, read, save }: Keeping): void {
  const held = heldRead(db, noteId, read.revision)
  const saved = Object.fromEntries(Object.entries(held?.saved ?? {})
    .filter(([made, by]) => by !== sessionId || (save !== undefined && made === save)))
  const { text: _, ...kept } = read
  const record: HeldRead = { ...kept, given: { ...held?.given, [sessionId]: read.title }, saved }
  db.prepare("INSERT OR REPLACE INTO human_note_reads (note_id, revision, blocks, at) VALUES (?, ?, ?, ?)")
    .run(noteId, read.revision, JSON.stringify(record), new Date().toISOString())
  db.prepare(`DELETE FROM human_note_reads WHERE note_id = @noteId AND (at < @oldest OR revision NOT IN
    (SELECT revision FROM human_note_reads WHERE note_id = @noteId ORDER BY at DESC, rowid DESC LIMIT @most))`)
    .run({ noteId, oldest: since(READS_KEPT_MS), most: READS_KEPT_EACH })
}

/** Drops every note's records that are past being kept: they hold words since removed. */
export function sweepReads(db: Database): void {
  db.prepare("DELETE FROM human_note_reads WHERE at < ?").run(since(READS_KEPT_MS))
}

/** What one chat's save asks for, as one word: the same again against the same text is the same save, sent twice. */
export const saveOf = (sessionId: string, asked: ReadonlyArray<string | undefined>): string =>
  createHash("sha256").update(JSON.stringify([sessionId, ...asked])).digest("hex")

/** Puts a save that has been made on its record, if that is still held. */
export function recordSave(db: Database, noteId: string, revision: string, { sessionId, save }: { sessionId: string; save: string }): void {
  const record = heldRead(db, noteId, revision)
  if (!record) return
  db.prepare("UPDATE human_note_reads SET blocks = ? WHERE note_id = ? AND revision = ?")
    .run(JSON.stringify({ ...record, saved: { ...record.saved, [save]: sessionId } }), noteId, revision)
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
