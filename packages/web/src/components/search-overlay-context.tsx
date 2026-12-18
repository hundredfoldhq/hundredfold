import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react"
import type { SearchKind } from "@/lib/search-api"

/** `quick`: search everything, commands included (Quick Open). `commands`: the commands alone. */
export type SearchMode = "commands" | "quick"

/** The kind the palette is narrowed to from the Chats section: a chat is a `session` to the search. */
export const CHATS_SEARCH_SCOPE: SearchKind = "session"

export interface SearchOverlayOptions {
  mode?: SearchMode
  scope?: SearchKind
  query?: string
}

export interface SearchOverlayRequest {
  /** Distinct per call, so asking twice in a row opens twice. */
  id: number
  mode: SearchMode
  scope?: SearchKind
  /** What seeds the palette: the caller's text, marked with `>` (shown as a pill) for the commands alone. */
  query?: string
}

interface SearchOverlay {
  request: SearchOverlayRequest | null
  /** Whether the palette is showing. */
  isOpen: boolean
  openSearch: (options?: SearchOverlayOptions) => void
  /** Closes it from outside (a chord's second key). */
  closeSearch: () => void
  /** The palette's own close (Escape, a click outside, a pick) tells the context it is no longer showing. */
  notifyClosed: () => void
}

const NOOP_OVERLAY: SearchOverlay = { request: null, isOpen: false, openSearch: () => {}, closeSearch: () => {}, notifyClosed: () => {} }

/** A surface rendered outside the app shell has no overlay to reach, so the
 *  default opener is a no-op — unit-rendering a filter row is not a bug. */
const SearchOverlayContext = createContext<SearchOverlay>(NOOP_OVERLAY)

/** The commands alone are a query marked with `>`; a caller's own text keeps it. */
function seedFor(mode: SearchMode, query: string | undefined): string | undefined {
  if (mode !== "commands") return query
  if (query === undefined) return ">"
  return query.startsWith(">") ? query : `>${query}`
}

/** Opening the palette with a mode, a scope or a seed needs a typed call: the keys reach it through the command registry. */
export function SearchOverlayProvider({ children }: { children: React.ReactNode }) {
  const [request, setRequest] = useState<SearchOverlayRequest | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const lastId = useRef(0)
  const openSearch = useCallback((options?: SearchOverlayOptions) => {
    lastId.current += 1
    const mode = options?.mode ?? "quick"
    setRequest({ id: lastId.current, mode, scope: options?.scope, query: seedFor(mode, options?.query) })
    setIsOpen(true)
  }, [])
  // Dropping the request unmounts the palette, which is what closes it from outside.
  const closeSearch = useCallback(() => {
    setRequest(null)
    setIsOpen(false)
  }, [])
  const notifyClosed = useCallback(() => setIsOpen(false), [])
  const value = useMemo(() => ({ request, isOpen, openSearch, closeSearch, notifyClosed }), [request, isOpen, openSearch, closeSearch, notifyClosed])
  return <SearchOverlayContext.Provider value={value}>{children}</SearchOverlayContext.Provider>
}

export function useSearchOverlay(): SearchOverlay {
  return useContext(SearchOverlayContext)
}
