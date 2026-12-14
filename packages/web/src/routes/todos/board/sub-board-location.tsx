import { useCallback, useMemo, useState, type ReactNode } from "react"
import { NavigationType } from "react-router-dom"
import { BoardLocationContext, type BoardLocation } from "./board-location"
import type { BoardId, SubBoardDepth } from "./board-route"
import { useTodoHandOff } from "./todos-tab-location"

/** Where a sub-board keeps its depth and filter search when the holder wants them kept somewhere other than React state:
 *  the pinned tab's stored record (sub-board-tab-state.ts). */
export interface SubBoardStore {
  depth: SubBoardDepth
  search: string
  setDepth: (depth: SubBoardDepth) => void
  setSearch: (search: string) => void
}

/** The depth and filter search: the holder's store when it supplies one, else React state of this provider's own. */
function useSubBoardState(initialDepth: SubBoardDepth, store: SubBoardStore | undefined): SubBoardStore {
  const [localDepth, setLocalDepth] = useState<SubBoardDepth>(initialDepth)
  const [localSearch, setLocalSearch] = useState("")
  return {
    depth: store?.depth ?? localDepth,
    search: store?.search ?? localSearch,
    setDepth: store?.setDepth ?? setLocalDepth,
    setSearch: store?.setSearch ?? setLocalSearch,
  }
}

/** The board location of a sub-board: the Todo whose sub-Todos it shows, which level it reads, and its filters. The
 *  pinned tab supplies a `store`, so the two values live in its own stored record; without one they are React state of
 *  this provider's own, written neither to the address bar nor to storage.
 *
 *  `setBoard` moves only the depth: a sub-board has one root and no switcher. A card opens its Todo the way the board
 *  in a layout tab does (a Todo tab where the layout takes one, else the Todo's page). */
export function SubBoardLocationProvider({
  rootId,
  initialDepth = "children",
  store,
  children,
}: {
  rootId: string
  initialDepth?: SubBoardDepth
  store?: SubBoardStore
  children: ReactNode
}) {
  const { depth, search, setDepth, setSearch } = useSubBoardState(initialDepth, store)
  const { openTodo, onClick } = useTodoHandOff()

  const board = useMemo<BoardId>(() => ({ kind: "subtree", rootId, depth }), [rootId, depth])
  const searchParams = useMemo(() => new URLSearchParams(search), [search])
  const setBoard = useCallback(
    (next: BoardId) => {
      if (next.kind === "subtree" && next.rootId === rootId) setDepth(next.depth)
    },
    [rootId, setDepth],
  )
  const setSearchParams = useCallback((next: URLSearchParams) => setSearch(next.toString()), [setSearch])
  const value = useMemo<BoardLocation>(
    // A fresh sub-board always starts at the top, so a return is never restored.
    () => ({ board, setBoard, searchParams, setSearchParams, navigationType: NavigationType.Push, openTodo }),
    [board, setBoard, searchParams, setSearchParams, openTodo],
  )
  return (
    <BoardLocationContext.Provider value={value}>
      <div onClick={onClick} className="flex h-full min-h-0 flex-1 flex-col">
        {children}
      </div>
    </BoardLocationContext.Provider>
  )
}
