import { useCallback, useMemo, useRef, type ReactNode } from "react"
import { NavigationType } from "react-router-dom"
import { useBoardTabHost } from "@/components/chat/file-open-context"
import { filtersFromSearchParams } from "@/lib/todo-filters"
import { BoardLocationContext, type BoardLocation } from "./board-location"
import type { BoardId } from "./board-route"
import { boardOfTabId, boardTabId, tabOwnSearch, tabSearchParams } from "./board-tab-key"
import { useBoardTabSearch, writeBoardTabSearch } from "./board-tab-state"
import { useTodoHandOff } from "./todos-tab-location"

/** The board location of a `board:` tab: the board and its Department and Project filters are the tab's id, the other
 *  filters the tab's stored record. A move that changes the id swaps the tab for the one that names it, or brings that
 *  one forward when it is open already; anything else is written to the record. None of it touches the filters the
 *  other boards remember. */
export function BoardTabLocationProvider({ tabId, children }: { tabId: string; children: ReactNode }) {
  const board = useMemo<BoardId>(() => boardOfTabId(tabId)?.board ?? { kind: "everything" }, [tabId])
  const own = useBoardTabSearch(tabId)
  const searchParams = useMemo(() => tabSearchParams(tabId, own), [tabId, own])
  const host = useBoardTabHost()
  const { openTodo, onClick } = useTodoHandOff()
  // Back on the tab it opened on is a return, which has the scroll put back; a board reached from there starts at the top.
  const openedOn = useRef(tabId).current
  const navigationType = tabId === openedOn ? NavigationType.Pop : NavigationType.Push

  const move = useCallback(
    (to: BoardId, search: URLSearchParams) => {
      const filters = filtersFromSearchParams(search)
      const next = boardTabId(to, filters)
      if (next === tabId) writeBoardTabSearch(tabId, tabOwnSearch(filters))
      else if (next) host?.replace(tabId, next, tabOwnSearch(filters))
    },
    [tabId, host],
  )
  // A change of board with no filters of its own to open carries the tab's.
  const setBoard = useCallback((to: BoardId, search?: URLSearchParams) => move(to, search ?? searchParams), [move, searchParams])
  const setSearchParams = useCallback((next: URLSearchParams) => move(board, next), [move, board])
  const value = useMemo<BoardLocation>(
    () => ({ board, setBoard, searchParams, setSearchParams, ownFilters: true, navigationType, openTodo }),
    [board, setBoard, searchParams, setSearchParams, navigationType, openTodo],
  )
  return (
    <BoardLocationContext.Provider value={value}>
      {/* The header's actions drop under the title once a narrow pane cannot hold both. */}
      <div
        data-testid="board-tab-view"
        onClick={onClick}
        className="relative flex h-full min-h-0 flex-1 flex-col [&_[data-slot=large-title-header]]:flex-wrap [&_[data-slot=large-title-heading]]:min-w-40"
      >
        {children}
      </div>
    </BoardLocationContext.Provider>
  )
}
