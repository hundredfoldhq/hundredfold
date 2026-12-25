import { filtersFromSearchParams, filtersToSearchParams, type TodoFilters } from "@/lib/todo-filters"
import { boardSegmentName, boardTabIdOf, parseBoardTabId } from "@/routes/chat/layout/core-tab-ids"
import { boardKey, boardPath, departmentBoard, type BoardId } from "./board-route"
import { appliedFilter, shownFilters } from "./board-scope"

/* A board's two written forms (specs/018-todo-projects/contracts/board-link.md): the link that is copied and the id of
 * a tab of its own. Both hold only what the board applies, so a filter remembered for another board, which may name a
 * project the reader on the other end cannot see, is in neither. */

const KEY_FIELDS = ["department", "project"] as const

/** A query with the colon of a ref left as it is, which a query may hold and reads better. */
const readable = (params: URLSearchParams): string => params.toString().replaceAll("%3A", ":")

/** The department and project filters `board` sends, in one order however they were ticked. Attention sends none. */
function keyFilters(board: BoardId, filters: TodoFilters): string {
  const params = new URLSearchParams()
  if (board.kind === "attention") return ""
  for (const field of KEY_FIELDS) {
    const entry = appliedFilter(board, filters, field)
    for (const value of [...(entry?.values ?? [])].sort()) params.append(entry?.not ? `not.${field}` : field, value)
  }
  return readable(params)
}

/** The id of `board`'s own tab. Null for a sub-board, which has a `todo-board:` tab of its own kind. */
export function boardTabId(board: BoardId, filters: TodoFilters): string | null {
  if (board.kind === "subtree") return null
  // A department with no link of its own has no tab of its own either: its id would not be read back.
  const at = board.kind === "department" ? departmentBoard(board.slug) : board
  const segment = encodeURIComponent(boardKey(at)).replaceAll("%3A", ":")
  return boardTabIdOf({ board: segment, filters: keyFilters(at, filters) })
}

/** The board a tab id names and the department and project filters in it; null for any other id. */
export function boardOfTabId(tabId: string): { board: BoardId; filters: TodoFilters } | null {
  const ref = parseBoardTabId(tabId)
  if (!ref) return null
  // Never null: an id whose segment does not decode is not a board tab's.
  const name = boardSegmentName(ref.board)!
  const board: BoardId = name === "everything" || name === "attention" ? { kind: name }
    : name.includes(":") ? { kind: "project", ref: name }
    : { kind: "department", slug: name }
  return { board, filters: filtersFromSearchParams(new URLSearchParams(ref.filters)) }
}

/** The filters a tab keeps beside its id: every one but the two the id holds. */
export function tabOwnSearch(filters: TodoFilters): string {
  const { department: _department, project: _project, ...fields } = filters.fields ?? {}
  return filtersToSearchParams({ ...filters, fields }).toString()
}

/** All of a tab's filters: its own, and the ones in its id. */
export function tabSearchParams(tabId: string, own: string): URLSearchParams {
  const params = new URLSearchParams(own)
  for (const [name, value] of new URLSearchParams(parseBoardTabId(tabId)?.filters)) params.append(name, value)
  return params
}

/** The path and query a copied link of `board` holds. */
export function boardLink(board: BoardId, filters: TodoFilters): string {
  const query = board.kind === "attention" ? "" : readable(filtersToSearchParams(shownFilters(board, filters)))
  return query ? `${boardPath(board)}?${query}` : boardPath(board)
}
