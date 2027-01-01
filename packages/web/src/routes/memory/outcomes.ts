/* How the last thing done to each entry went. Kept outside the page: an answer can come once the panel it was asked from
 * has closed, or the page has been left, and it is still said. */
import { useSyncExternalStore } from "react"

/** A move out of a private store that waits for a yes: where to, and who would be able to read it there. */
export interface MoveAsk {
  store: string
  storeName: string
  /** The store it is leaving, as it was named when the question was asked. */
  fromName: string
  readers: string[]
  /** How many more will be able to read it, whom the mover is not told of. */
  otherReaders: number
}

export interface Outcome {
  entryId: string
  ok: boolean
  words: string
  /** The entry's text, to say which one is meant where it is not on screen. */
  about?: string
  /** The entry is gone for good: whatever shows it closes. */
  deleted?: boolean
  /** The store the entry was in: its words go when that store is no longer the viewer's to read. */
  store?: string
  ask?: MoveAsk
}

const byViewer = new Map<string, readonly Outcome[]>()
const listeners = new Set<() => void>()
const NONE: readonly Outcome[] = []

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function write(viewer: string, next: readonly Outcome[]): void {
  byViewer.set(viewer, next)
  for (const listener of listeners) listener()
}

const read = (viewer: string): readonly Outcome[] => byViewer.get(viewer) ?? NONE

export function forget(viewer: string, entryId: string): void {
  const now = read(viewer)
  if (now.some((each) => each.entryId === entryId)) write(viewer, now.filter((each) => each.entryId !== entryId))
}

/** The newest last. */
export function record(viewer: string, outcome: Outcome): void {
  write(viewer, [...read(viewer).filter((each) => each.entryId !== outcome.entryId), outcome])
}

/**
 * What went well has been said once the page is asked something else. What failed stays until it is seen to, and that an
 * entry is deleted stays true: only its words go.
 */
export function forgetDone(viewer: string): void {
  const now = read(viewer)
  if (!now.some((each) => each.ok && each.words)) return
  write(viewer, now.flatMap((each) => {
    if (!each.ok) return [each]
    return each.deleted ? [{ ...each, words: "" }] : []
  }))
}

/** Drops the words of every entry in a store the viewer has lost. That one is deleted stays. */
export function dropOutcomes(viewer: string, lost: (store: string) => boolean): void {
  const now = read(viewer)
  const gone = (each: Outcome) => each.store !== undefined && lost(each.store)
  if (!now.some(gone)) return
  write(viewer, now.flatMap((each) => {
    if (!gone(each)) return [each]
    return each.deleted ? [{ entryId: each.entryId, ok: true, words: "", deleted: true }] : []
  }))
}

export const useOutcomes = (viewer: string): readonly Outcome[] => useSyncExternalStore(subscribe, () => read(viewer))
