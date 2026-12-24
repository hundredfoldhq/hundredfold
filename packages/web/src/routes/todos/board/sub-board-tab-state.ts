import { useCallback } from "react"
import type { SubBoardDepth } from "./board-route"
import { createTabRecords } from "./tab-records"

/* A pinned sub-board tab's own state: how deep it reads and the filters it carries, one record per Todo
 * (`hundredfold-sub-board-tab:<todoId>`, tab-records.ts). The record goes when the tab closes (clearSubBoardTabState). */

export interface SubBoardTabState {
  depth: SubBoardDepth
  /** The filter set, as the query string the filter bar writes. */
  search: string
}

const records = createTabRecords<SubBoardTabState>(
  "hundredfold-sub-board-tab:",
  (stored) => ({ depth: stored.depth === "all" ? "all" : "children", search: typeof stored.search === "string" ? stored.search : "" }),
  { depth: "children", search: "" },
)

export const readSubBoardTabState = records.read
export const clearSubBoardTabState = records.clear

export function writeSubBoardTabState(todoId: string, next: SubBoardTabState): void {
  records.write(todoId, { depth: next.depth, search: next.search })
}

/** The tab's state for one Todo, and the two moves it makes. A depth change keeps the filters; a filter change
 *  keeps the depth. */
export function useSubBoardTabState(todoId: string) {
  const state = records.useRecord(todoId)
  const setDepth = useCallback(
    (depth: SubBoardDepth) => writeSubBoardTabState(todoId, { ...readSubBoardTabState(todoId), depth }),
    [todoId],
  )
  const setSearch = useCallback(
    (search: string) => writeSubBoardTabState(todoId, { ...readSubBoardTabState(todoId), search }),
    [todoId],
  )
  return { state, setDepth, setSearch }
}
