import { useCallback, useEffect, useMemo } from "react"
import { filtersFromSearchParams, filtersToSearchParams, hasFilterParams, readPersistedFilters, writePersistedFilters, type TodoFilters } from "@/lib/todo-filters"
import type { BoardId } from "./board-route"
import { shownFilters, withRemembered } from "./board-scope"

const DEFAULT_FILTERS: TodoFilters = { status: "open" }
/** The board that applies every filter, for a caller that names none. */
const EVERYTHING: BoardId = { kind: "everything" }

/**
 * The board's filter set, reconciled between the URL and localStorage.
 *
 * The URL is the authoritative, shareable copy: a URL that names any filter
 * wins, and is mirrored back to storage so the next empty URL can restore it.
 * An empty URL (a board switch, a new tab, a bare bookmark) falls back to the
 * stored set, and the URL is rewritten once to match — so the restored view is
 * reload-stable and still shareable. The URL holds only what `board` applies
 * (board-scope.ts); what it ignores stays in storage for a board that does.
 *
 * `setFilters` writes storage before touching the URL, so a clear writes the
 * cleared set and the storage fallback on the next render cannot resurrect the
 * filter the operator just removed.
 *
 * `enabled` is false for a board that has no filters of its own (Attention),
 * which reads and writes the URL exactly as before.
 *
 * `persist` is false for a board whose location owns its filters (a sub-board's
 * pop-up) and for a board member's, who has no filter row: the set lives only in
 * the location's search params, and the remembered filters are neither read nor
 * written.
 */
export function useBoardFilters(
  searchParams: URLSearchParams,
  setSearchParams: (next: URLSearchParams, opts?: { replace?: boolean }) => void,
  enabled = true,
  persist = true,
  board: BoardId = EVERYTHING,
): { filters: TodoFilters; setFilters: (next: TodoFilters) => void } {
  const fromUrl = hasFilterParams(searchParams)
  const urlFilters = useMemo(() => filtersFromSearchParams(searchParams), [searchParams])
  // The read is memoised per URL commit and board so a state-only re-render cannot churn `filters`. Per board too:
  // two boards' addresses can both be empty while what is stored has changed between them.
  const remembers = enabled && persist
  const stored = useMemo(() => (remembers ? readPersistedFilters() : null), [remembers, searchParams, board])
  const filters = useMemo(
    () => (!enabled ? urlFilters : fromUrl ? withRemembered(board, urlFilters, stored) : stored ?? DEFAULT_FILTERS),
    [enabled, fromUrl, urlFilters, stored, board],
  )

  // A URL-driven arrival (a shared link, back/forward) is worth remembering too.
  useEffect(() => {
    if (remembers && fromUrl) writePersistedFilters(filters)
  }, [remembers, fromUrl, filters])

  // The address holds only what the board applies, since it is what gets copied: a filter it ignores is taken off it, and
  // an empty one has the stored set mirrored into it once, so the restored view is reload-stable and still shareable.
  useEffect(() => {
    if (!enabled) return
    if (fromUrl) {
      const shown = shownFilters(board, urlFilters)
      if (shown !== urlFilters) setSearchParams(filtersToSearchParams(shown), { replace: true })
      return
    }
    const mirrored = stored && filtersToSearchParams(shownFilters(board, stored))
    if (mirrored?.toString()) setSearchParams(mirrored, { replace: true })
  }, [enabled, fromUrl, urlFilters, stored, board, setSearchParams])

  const setFilters = useCallback(
    (next: TodoFilters) => {
      if (remembers) writePersistedFilters(next)
      setSearchParams(filtersToSearchParams(shownFilters(board, next)), { replace: false })
    },
    [remembers, board, setSearchParams],
  )

  return { filters, setFilters }
}
