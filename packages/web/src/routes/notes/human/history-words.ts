// A note's history in the reader's words (specs/025-notes-canvas, User Story 6): the changes and the saved versions on
// one line of time, newest first, cut into days.
import { dayLabel } from "@/routes/todos/task-page/activity-feed"
import type { NoteChange } from "./api"

export type HistoryItem =
  | { kind: "change"; id: string; at: string; change: NoteChange }
  | { kind: "version"; id: string; at: string }

export interface HistoryDay {
  label: string
  items: HistoryItem[]
}

/**
 * Newest first. A version is kept just before the change that comes after it, so at the same moment the change goes
 * above: everything above a version is what restoring it takes out.
 */
export function historyItems(changes: readonly NoteChange[], versions: ReadonlyArray<{ id: string; at: string }>): HistoryItem[] {
  const items: HistoryItem[] = [
    ...versions.map(({ id, at }): HistoryItem => ({ kind: "version", id, at })),
    ...changes.map((change): HistoryItem => ({ kind: "change", id: change.id, at: change.startedAt, change })),
  ]
  // Turned round first, so that of two at one moment the one listed later comes first.
  return items.reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || Number(a.kind === "version") - Number(b.kind === "version"))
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

export interface Words {
  /** Who made a change, by name: never asked for the reader's own. */
  name(change: NoteChange): string
  /** What an edit did to the note, as the agents' notice says it. */
  edited(change: NoteChange): string
}

export const who = (change: NoteChange, words: Words): string => (change.you ? "You" : words.name(change))

/** The change an undo took back, while that undo stands. */
function takenBy(undo: NoteChange, all: readonly NoteChange[], words: Words): string {
  const original = all.find((one) => one.undoneBy === undo.id)
  if (!original) return "took back a change"
  const what = original.kind === "restore" ? "restore" : "change"
  const own = original.by === undo.by && original.agent === undo.agent
  if (own) return `took back ${undo.you ? "your" : "their"} own ${what}`
  return `took back ${original.you ? "your" : `${words.name(original)}’s`} ${what}`
}

/** Follows the name: "changed 3 lines". */
export function whatWasDone(change: NoteChange, all: readonly NoteChange[], words: Words): string {
  if (change.kind === "made") return "made the note"
  if (change.kind === "restore") return "restored an earlier version"
  if (change.kind === "undo") return takenBy(change, all, words)
  return words.edited(change)
}
