// The last search's answer, shown until the next one's comes and dropped with the search. It is kept here rather than by
// the query library, so that a note that is gone is taken out of it as it is out of the cached answers (FR-032).
import { useEffect, useReducer, useRef } from "react"

const listeners = new Set<(note: unknown) => void>()

/** Takes a note that is gone out of every answer that is kept. */
export function noteGone(note: unknown): void {
  for (const listener of listeners) listener(note)
}

/**
 * This search's answer, or while it is on its way the last search's. Nothing is kept through a time when none is asked,
 * or past a search that failed. `without` must be the same function from one drawing to the next.
 */
export function useKeptAnswer<T>(asked: boolean, answer: T | undefined, failed: boolean, without: (kept: T, note: unknown) => T): T | undefined {
  const kept = useRef<T | undefined>(undefined)
  const [, changed] = useReducer((times: number) => times + 1, 0)
  if (!asked || failed) kept.current = undefined
  else if (answer !== undefined) kept.current = answer
  useEffect(() => {
    const drop = (note: unknown) => {
      if (kept.current === undefined) return
      kept.current = without(kept.current, note)
      changed()
    }
    listeners.add(drop)
    return () => void listeners.delete(drop)
  }, [without])
  return asked ? answer ?? kept.current : answer
}
