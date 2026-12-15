import { useCallback, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"

/* What someone has started writing on a Todo's Comments tab: the composer's text, the comment it
 * replies to, the files staged for it, and an edit in progress. Todo detail mounts only the tab
 * on screen, so this state lives here, keyed by Todo, rather than in the tab: switching to
 * Activity and back (or to another Todo and back) finds the draft as it was left. It is kept for
 * the app's lifetime only, beside its query client (so each client, a test's included, starts
 * with none), and sending a comment clears it. */

interface Drafts {
  values: Map<string, unknown>
  listeners: Set<() => void>
}

const stores = new WeakMap<QueryClient, Drafts>()

function draftsOf(client: QueryClient): Drafts {
  let drafts = stores.get(client)
  if (!drafts) {
    drafts = { values: new Map(), listeners: new Set() }
    stores.set(client, drafts)
  }
  return drafts
}

/** A `useState` whose value is kept under `key` across unmounts. A new key starts from what is kept under it.
 *  The store is the only copy, so every component reading a key sees each write to it: a send that fails after
 *  its box has gone puts the text back in whichever box is on screen for that comment by then. */
export function useCommentDraft<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const drafts = draftsOf(useQueryClient())
  const initialRef = useRef(initial)
  const read = useCallback((): T => (drafts.values.has(key) ? (drafts.values.get(key) as T) : initialRef.current), [drafts, key])
  const subscribe = useCallback((listener: () => void) => {
    drafts.listeners.add(listener)
    return () => { drafts.listeners.delete(listener) }
  }, [drafts])
  const value = useSyncExternalStore(subscribe, read)
  const set = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    drafts.values.set(key, typeof next === "function" ? (next as (value: T) => T)(read()) : next)
    for (const listener of [...drafts.listeners]) listener()
  }, [drafts, key, read])
  return [value, set]
}
