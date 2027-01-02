import { useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useKeptAnswer } from "@/lib/kept-answer"
import { searchGlobal, type GlobalSearchWire, type SearchKind } from "@/lib/search-api"

export const GLOBAL_SEARCH_KEY = ["global-search"] as const

/** Matches the Todos filter bar, so the two search boxes feel like one thing. */
const DEBOUNCE_MS = 250

/** The typed query settles before it is sent: a fast typist produces one
 *  request, not one per keystroke. */
export function useDebouncedQuery(value: string, delayMs: number = DEBOUNCE_MS): string {
  const [settled, setSettled] = useState(value)
  const timer = useRef<number | null>(null)
  useEffect(() => {
    if (timer.current != null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      timer.current = null
      setSettled(value)
    }, delayMs)
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current)
    }
  }, [value, delayMs])
  return settled
}

export interface GlobalSearchRequest {
  query: string
  scope?: SearchKind
  literal: boolean
}

const withoutGone = (found: GlobalSearchWire, gone: unknown): GlobalSearchWire =>
  ({ ...found, results: found.results.filter((one) => one.kind !== "note" || one.id !== gone) })

/**
 * The overlay's one read. An empty or whitespace query asks for nothing, and the
 * last payload stays on screen while the next is fetched so the panes never
 * collapse to their loading state mid-typing.
 */
export function useGlobalSearch({ query, scope, literal }: GlobalSearchRequest) {
  const settled = useDebouncedQuery(query)
  const text = settled.trim()
  const search = useQuery<GlobalSearchWire>({
    queryKey: [...GLOBAL_SEARCH_KEY, text, scope ?? null, literal],
    queryFn: ({ signal }) => searchGlobal({ q: text, ...(scope ? { scope } : {}), literal }, signal),
    enabled: text.length > 0,
    // An answer can name a person's notes, and what may be read of them can change at any moment: it is asked each time,
    // and none is cached once it is off the screen (FR-032).
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    // A query the grammar rejects is a 400 the operator has to fix, not a
    // transient failure worth asking again for.
    retry: false,
  })
  // Emptying the field drops it at once, ahead of the settling.
  const asked = text.length > 0 && query.trim().length > 0
  const data = useKeptAnswer(asked, search.data, search.isError, withoutGone)
  return { data, error: search.error, isFetching: search.isFetching, isPending: search.isPending }
}
