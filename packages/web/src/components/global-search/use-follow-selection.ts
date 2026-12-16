import { useLayoutEffect, useRef } from "react"

/**
 * Keeps the selected row in view in the list that scrolls: Enter acts on it, so it must never be somewhere the
 * operator cannot see. A new query starts the list at its top, as it does the selection. Within one query the list
 * scrolls just far enough to show a selection that moved, whether the arrows moved it or new results did. The pointer
 * only selects what is already in view, so it scrolls nothing.
 *
 * Returns the list's ref, and what the pointer selects with.
 */
export function useFollowSelection(query: string, selected: number, selectedKey: string | undefined, select: (index: number) => void) {
  const list = useRef<HTMLDivElement>(null)
  const shownQuery = useRef(query)
  const byPointer = useRef(false)
  useLayoutEffect(() => {
    const pointed = byPointer.current
    byPointer.current = false
    const newQuery = shownQuery.current !== query
    shownQuery.current = query
    if (!list.current) return
    // The first row goes with the heading above it.
    if (newQuery || (selected === 0 && !pointed)) list.current.scrollTop = 0
    else if (!pointed) list.current.querySelector("[role='option'][aria-selected='true']")?.scrollIntoView?.({ block: "nearest" })
  }, [query, selected, selectedKey])
  const selectByPointer = (index: number) => {
    if (index === selected) return
    byPointer.current = true
    select(index)
  }
  return { list, selectByPointer }
}
