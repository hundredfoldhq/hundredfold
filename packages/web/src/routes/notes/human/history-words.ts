// A note's history in the reader's words (specs/025-notes-canvas, User Story 6): the changes and the saved versions on
// one line of time, newest first, cut into days.
import { dayLabel } from "@/routes/todos/task-page/activity-feed"
import type { NoteChange } from "./api"

export type HistoryItem =
  /** One author's changes, made in a row a few minutes apart, are one item: oldest first, and named by the oldest. */
  | { kind: "change"; id: string; at: string; changes: NoteChange[] }
  | { kind: "version"; id: string; at: string }

export interface HistoryDay {
  label: string
  items: HistoryItem[]
}

/** This far apart at most, from one ending to the next beginning. */
export const TOGETHER_MS = 5 * 60_000
/** From a row's first change to its last, at most: one Undo is not to take back hours of work. */
export const ROW_MS = 30 * 60_000

const sameAuthor = (one: NoteChange, other: NoteChange): boolean =>
  one.by === other.by && one.agent === other.agent && one.you === other.you

/** Edits go together, and undos. A restore and a made note are each told by themselves. */
function together(older: NoteChange, newer: NoteChange): boolean {
  if (newer.kind !== older.kind || (newer.kind !== "edit" && newer.kind !== "undo")) return false
  // Taken back and standing are said apart, so that what is offered is all that stands.
  if (!sameAuthor(older, newer) || (older.undoneBy === null) !== (newer.undoneBy === null)) return false
  const [end, start] = [new Date(older.endedAt ?? older.startedAt), new Date(newer.startedAt)]
  return start.getTime() - end.getTime() <= TOGETHER_MS && end.toDateString() === start.toDateString()
}

/** Whether `next`, made after all of `row`, goes in it. */
const joins = (row: readonly NoteChange[], next: NoteChange): boolean =>
  together(row.at(-1)!, next) && Date.parse(next.startedAt) - Date.parse(row[0]!.startedAt) <= ROW_MS

/**
 * Newest first in, and out. A saved version between two changes keeps them apart. A row is made up from its oldest change
 * on, so that one already seen keeps its members as newer changes arrive.
 */
function folded(items: readonly HistoryItem[]): HistoryItem[] {
  const out: HistoryItem[] = []
  for (const item of [...items].reverse()) {
    const last = out.at(-1)
    if (item.kind === "change" && last?.kind === "change" && joins(last.changes, item.changes[0]!)) {
      out[out.length - 1] = { ...last, at: item.at, changes: [...last.changes, ...item.changes] }
    } else out.push(item)
  }
  return out.reverse()
}

/**
 * Newest first. A version is kept just before the change that comes after it, so at the same moment the change goes
 * above: everything above a version is what restoring it takes out.
 */
export function historyItems(changes: readonly NoteChange[], versions: ReadonlyArray<{ id: string; at: string }>): HistoryItem[] {
  const items: HistoryItem[] = [
    ...versions.map(({ id, at }): HistoryItem => ({ kind: "version", id, at })),
    ...changes.map((change): HistoryItem => ({ kind: "change", id: change.id, at: change.startedAt, changes: [change] })),
  ]
  // Turned round first, so that of two at one moment the one listed later comes first.
  return folded(items.reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || Number(a.kind === "version") - Number(b.kind === "version")))
}

export function byDay(items: readonly HistoryItem[], now: Date): HistoryDay[] {
  const days: HistoryDay[] = []
  for (const item of items) {
    const label = dayLabel(item.at, now)
    if (days.at(-1)?.label !== label) days.push({ label, items: [] })
    days.at(-1)!.items.push(item)
  }
  return days
}

export const timeOf = (at: string): string => new Date(at).toLocaleTimeString(undefined, { timeStyle: "short" })

/** "Today at 7:41 PM", "Tuesday at 7:41 PM", and the date once it is a week old. */
export function whenWas(at: string, now = new Date()): string {
  const date = new Date(at)
  const startOfDay = (of: Date) => new Date(of.getFullYear(), of.getMonth(), of.getDate()).getTime()
  const back = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  const year = date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const }
  const day = back === 0 ? "Today"
    : back === 1 ? "Yesterday"
      : date.toLocaleDateString("en-GB", back < 7 ? { weekday: "long" } : { day: "numeric", month: "short", ...year })
  return `${day} at ${timeOf(at)}`
}

export interface Words {
  /** Who made a change, by name: never asked for the reader's own. */
  name(change: NoteChange): string
  /** What edits did to the note, as the agents' notice says it. */
  edited(changes: readonly NoteChange[]): string
  /** The lines of the note, as it now is, that the changes altered. */
  lines(changes: readonly NoteChange[]): string[]
}

export const who = (change: NoteChange, words: Words): string => (change.you ? "You" : words.name(change))

/** Whose the changes an undo took back were, as the one who took them back is spoken of. */
function whose(original: NoteChange, undo: NoteChange, words: Words): string {
  if (original.by === undo.by && original.agent === undo.agent) return undo.you ? "your own" : "their own"
  return original.you ? "your" : `${words.name(original)}’s`
}

/** What undos took back, while they stand. */
function takenBy(undos: readonly NoteChange[], all: readonly NoteChange[], words: Words): string {
  const ids = new Set(undos.map((undo) => undo.id))
  const originals = all.filter((one) => one.undoneBy !== null && ids.has(one.undoneBy))
  const [original] = originals
  const many = originals.length || undos.length
  if (!original || originals.some((one) => !sameAuthor(one, original) || one.kind !== original.kind)) {
    return many === 1 ? "took back a change" : `took back ${many} changes`
  }
  const [what, whats] = original.kind === "restore" ? ["restore", "restores"] : ["change", "changes"]
  const of = whose(original, undos[0]!, words)
  return many === 1 ? `took back ${of} ${what}` : `took back ${many} of ${of} ${whats}`
}

/** Follows the name: "changed 3 lines". `changes` are one item's, all of a kind. */
export function whatWasDone(changes: readonly NoteChange[], all: readonly NoteChange[], words: Words): string {
  const { kind } = changes[0]!
  if (kind === "made") return "made the note"
  if (kind === "restore") return "restored an earlier version"
  if (kind === "undo") return takenBy(changes, all, words)
  return words.edited(changes)
}
