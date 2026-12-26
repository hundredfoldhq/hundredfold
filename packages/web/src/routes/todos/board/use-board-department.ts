import { useCallback, useRef } from "react"
import { filtersToSearchParams, writePersistedFilters, type TodoFilters } from "@/lib/todo-filters"
import type { FieldFilter } from "@/lib/todo-filter-params"
import type { BoardDepartment, BoardProject } from "../filter-fields"
import { useBoardLocation } from "./board-location"
import { isSameBoard } from "./board-route"
import { appliedFilter, boardDepartmentOf, pickDepartment, pickProject, shownFilters, type ScopeMove } from "./board-scope"

/** The Department and Project fields on a board of its own department or project. A choice the board cannot show
 *  opens the one that can (board-scope.ts), with that choice and the rest of the filters as they are.
 *  `leavingByChip` is true for the board change this makes, so what the reader has open can stay open. */
export function useBoardChips(filters: TodoFilters, setFilters: (next: TodoFilters) => void) {
  const { board, setBoard, ownFilters } = useBoardLocation()
  const leavingByChip = useRef(false)

  const move = useCallback(
    (to: ScopeMove | null) => {
      if (!to) return
      if (isSameBoard(to.board, board)) return setFilters(to.filters)
      // Stored too: a choice that leaves no filter at all has no query to say so, and an empty one reads the store.
      if (!ownFilters) writePersistedFilters(to.filters)
      leavingByChip.current = true
      setBoard(to.board, filtersToSearchParams(shownFilters(to.board, to.filters)))
    },
    [board, setBoard, setFilters, ownFilters],
  )

  const own = boardDepartmentOf(board)
  const boardDepartment: BoardDepartment | undefined = own === null ? undefined
    : { slug: own, onPick: (next: FieldFilter | undefined) => move(pickDepartment(board, filters, next)) }
  // A sub-board has no Project filter: its Todos share their root's. Everywhere else the chip is an ordinary filter.
  const boardProject: BoardProject | null | undefined = board.kind === "subtree" ? null
    : board.kind === "everything" || board.kind === "attention" ? undefined
    : {
        own: board.kind === "project",
        value: board.kind === "project" ? { values: [board.ref] } : appliedFilter(board, filters, "project"),
        onPick: (next: FieldFilter | undefined) => move(pickProject(board, filters, next)),
      }
  return { boardDepartment, boardProject, leavingByChip }
}
