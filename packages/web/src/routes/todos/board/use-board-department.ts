import { useCallback, useRef } from "react"
import { filtersToSearchParams, withField, writePersistedFilters, type TodoFilters } from "@/lib/todo-filters"
import type { FieldFilter } from "@/lib/todo-filter-params"
import type { BoardDepartment } from "../filter-fields"
import { useBoardLocation } from "./board-location"

/** The Department field on a department board. Only the Everything board can show other or several departments, so any
 *  choice besides the board's own opens it with that choice and the rest of the filters as they are.
 *  `leavingByDepartment` is true for the board change this makes, so what the reader has open can stay open. */
export function useBoardDepartment(filters: TodoFilters) {
  const { board, setBoard } = useBoardLocation()
  const leavingByDepartment = useRef(false)
  const slug = board.kind === "department" ? board.slug : null

  const onPick = useCallback(
    (next: FieldFilter | undefined) => {
      if (next && !next.not && next.values.length === 1 && next.values[0] === slug) return
      const picked = withField(filters, "department", next)
      // Stored too: a choice that leaves no filter at all has no query to say so, and an empty one reads the store.
      writePersistedFilters(picked)
      leavingByDepartment.current = true
      setBoard({ kind: "everything" }, filtersToSearchParams(picked))
    },
    [filters, setBoard, slug],
  )

  const boardDepartment: BoardDepartment | undefined = slug === null ? undefined : { slug, onPick }
  return { boardDepartment, leavingByDepartment }
}
