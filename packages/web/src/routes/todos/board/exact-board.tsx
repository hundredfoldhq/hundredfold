import { useMemo, type ReactNode } from "react"
import { useKnownBoards } from "@/hooks/use-projects"
import { RouteLoading } from "@/components/route-loading"
import { BoardLocationContext, useBoardLocation } from "./board-location"
import { parseBoardParam } from "./board-route"
import { BoardSkeleton } from "./board-states"

/** The location with its board matched exactly where the link's spelling names one, before the lower-cased one
 *  (contracts/board-link.md). Here rather than in the location itself, which loads before the app's API does. The board
 *  is not mounted while the spelling is read, so nothing rewrites the address or storage for the wrong one. */
export function ExactBoard({ embedded = false, children }: { embedded?: boolean; children: ReactNode }) {
  const location = useBoardLocation()
  const { known, reading } = useKnownBoards(location.name)
  const value = useMemo(
    () => (known ? { ...location, board: parseBoardParam(location.name, known) } : location),
    [location, known],
  )
  // In a pane the chat layout supplies the chrome, which the route's own loading frame would draw again.
  if (reading) return embedded ? <div className="min-h-0 flex-1 overflow-hidden"><BoardSkeleton embedded /></div> : <RouteLoading />
  return <BoardLocationContext.Provider value={value}>{children}</BoardLocationContext.Provider>
}
