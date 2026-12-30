/* What the Review tab holds outside the gateway's answers: how the last decisions went, the rows that were not decided,
 * and a question that waits for a yes. Kept outside the tab, since an answer can come once it has been left. All of it
 * quotes entries, so it goes with the right to read their stores (lost-stores.ts). */
import { useSyncExternalStore } from "react"
import type { MemorySuggestionWire } from "@/lib/memory-api"
import type { Skipped, Verb } from "./words"
import type { Sent } from "./use-review"

/** A decision that was not made, with the row as it was. */
export interface Miss {
  suggestion: MemorySuggestionWire
  verb: Verb
  code: string
  /** The ids listed above it when it was asked, so that a row kept after it has gone stands where it was. */
  above: readonly string[]
}

export interface Result {
  verb: Verb
  target?: string
  done: number
  missed: number
  skipped: Skipped
  /** Said in place of the counts when the whole request came to nothing. */
  failed?: string
}

/** Decisions that would move entries out of a private store, waiting for a yes. Nothing has been done. */
export interface Ask extends Sent {
  readers: string[]
  otherReaders: number
  /** A yes was given and more would have moved than was shown, so it is asked again. */
  changed: boolean
}

export interface Held {
  result: Result | null
  misses: readonly Miss[]
  ask: Ask | null
}

const NOTHING: Held = { result: null, misses: [], ask: null }
const byViewer = new Map<string, Held>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const readReview = (viewer: string): Held => byViewer.get(viewer) ?? NOTHING

export function writeReview(viewer: string, next: Partial<Held>): void {
  byViewer.set(viewer, { ...readReview(viewer), ...next })
  for (const listener of listeners) listener()
}

export const clearReview = (viewer: string): void => writeReview(viewer, NOTHING)

/** Those of the entries it quotes, and the one the person chose. A suggested store is only ever named as it is now. */
const stores = (ask: Ask): string[] => [...ask.sent.map((row) => row.entry.store), ...(ask.target ? [ask.target] : [])]

/** Drops whatever quotes an entry of a store the viewer has lost, or names one they chose. */
export function dropReview(viewer: string, lost: (store: string) => boolean): void {
  const { result, misses, ask } = readReview(viewer)
  const kept = misses.filter((miss) => !lost(miss.suggestion.entry.store))
  const asking = ask && stores(ask).some(lost) ? null : ask
  const named = result?.target !== undefined && lost(result.target) ? { ...result, target: undefined } : result
  if (kept.length === misses.length && asking === ask && named === result) return
  writeReview(viewer, { result: named, misses: kept, ask: asking })
}

export const useReview = (viewer: string): Held => useSyncExternalStore(subscribe, () => readReview(viewer))
