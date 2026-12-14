import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"

/* What someone has started writing on a Todo's Comments tab: the composer's text, the comment it
 * replies to, the files staged for it, and an edit in progress. Todo detail mounts only the tab
 * on screen, so this state lives here, keyed by Todo, rather than in the tab: switching to
 * Activity and back (or to another Todo and back) finds the draft as it was left. It is kept for
 * the app's lifetime only, beside its query client (so each client, a test's included, starts
 * with none), and sending a comment clears it. */

const stores = new WeakMap<QueryClient, Map<string, unknown>>()

function draftsOf(client: QueryClient): Map<string, unknown> {
  let drafts = stores.get(client)
  if (!drafts) {
    drafts = new Map()
    stores.set(client, drafts)
  }
  return drafts
}

/** A `useState` whose value is kept under `key` across unmounts. A new key starts from what is kept under it.
 *  The setter writes the store at once, not inside React's updater, so a write made after the section
 *  has unmounted (a send that settles once its tab is gone) still lands. */
export function useCommentDraft<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const drafts = draftsOf(useQueryClient())
  const initialRef = useRef(initial)
  const read = useCallback((): T => (drafts.has(key) ? (drafts.get(key) as T) : initialRef.current), [drafts, key])
  const [state, setState] = useState(() => ({ key, value: read() }))
  // Another Todo on the same mounted section: take up its draft, not the last one's.
  let current = state
  if (state.key !== key) {
    current = { key, value: read() }
    setState(current)
  }
  const set = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    const value = typeof next === "function" ? (next as (value: T) => T)(read()) : next
    drafts.set(key, value)
    setState({ key, value })
  }, [drafts, key, read])
  return [current.value, set]
}
