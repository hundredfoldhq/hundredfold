import type { BlockChangeWire, SyncWire } from "@/lib/calendar-api"
import { ACCESS_GONE, CHANGE_GROUPS, sentence, startsAt } from "../labels"
import type { SchedulerState } from "./run-text"

/* What the calendar's one status button says: the most pressing thing about the scheduler and the sync, in two words. */

/** Which kind of change the others are said by: what moved, else what was added, else what was removed. */
const leading = (changes: readonly BlockChangeWire[]) => CHANGE_GROUPS.find((group) => changes.some((change) => change.kind === group.kind))!

const countOfKind = (changes: readonly BlockChangeWire[]): { kind: BlockChangeWire["kind"]; count: number } => {
  const { kind } = leading(changes)
  return { kind, count: changes.filter((change) => change.kind === kind).length }
}

export type StatusTone = "quiet" | "news" | "warn"
export interface StatusWords { label: string; tone: StatusTone }

export function statusWords(state: SchedulerState, changes: readonly BlockChangeWire[], sync: SyncWire): StatusWords {
  if (state.warn) return { label: state.label, tone: "warn" }
  if (sync.connected && sync.lastError) return { label: "Google isn't syncing", tone: "warn" }
  if (changes.length === 0 || state.label === "Running") return { label: state.label, tone: state.label === "Running" ? "news" : "quiet" }
  const { kind, count } = countOfKind(changes)
  return { label: `${count} ${kind}`, tone: "news" }
}

/** `3 blocks moved`. */
export function changesHeading(changes: readonly BlockChangeWire[]): string {
  const { kind, count } = countOfKind(changes)
  return `${count} ${count === 1 ? "block" : "blocks"} ${kind}`
}

/** Where a block went, or where it was. */
export function changeSpanText(change: BlockChangeWire, zone: string): string {
  const start = startsAt(change.start, zone)
  if (change.kind === "removed") return `Removed from ${start}`
  return change.from ? `${startsAt(change.from.start, zone)} to ${start}` : `Added at ${start}`
}

/** Why a sync fails, and what puts it right: consent given again, or for a passing fault nothing but time. */
export const syncFault = (sync: SyncWire, where: string): string =>
  (sync.status === "auth_expired" ? `${ACCESS_GONE} Reconnect it in ${where}.` : `${sentence(sync.lastError!)} It is tried again by itself. If it goes on failing, see ${where}.`)
