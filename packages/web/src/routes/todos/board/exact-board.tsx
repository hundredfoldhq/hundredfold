import { useMemo, type ReactNode } from "react"
import { useKnownBoards } from "@/hooks/use-projects"
import { BoardLocationContext, useBoardLocation } from "./board-location"
import { parseBoardParam } from "./board-route"

/** The location with its board matched exactly where the link's spelling names one, before the lower-cased one
 *  (contracts/board-link.md). Here rather than in the location itself, which loads before the app's API does. */
export function ExactBoard({ children }: { children: ReactNode }) {
  const location = useBoardLocation()
  const known = useKnownBoards(location.name)
  const value = useMemo(
    () => (known ? { ...location, board: parseBoardParam(location.name, known) } : location),
    [location, known],
  )
  return <BoardLocationContext.Provider value={value}>{children}</BoardLocationContext.Provider>
}
