import { useState } from "react"
import type { DepartmentRowWire } from "@/lib/department-api"
import { boardDepartmentOf } from "../board-scope"
import type { BoardId } from "../board-route"

/** Which department rows the menu lists. Archived ones wait behind "Show archived",
 *  except the one whose board (or whose project's board) is open, which is listed so the menu shows where you are. */
export function useArchivedRows(board: BoardId, departments: DepartmentRowWire[] | undefined) {
  const [shown, setShown] = useState(false)
  const rows = departments ?? []
  const current = boardDepartmentOf(board)
  const hidden = rows.filter((dept) => dept.archived && dept.slug !== current).length
  return {
    listed: rows.filter((dept) => !dept.archived || shown || dept.slug === current),
    count: hidden,
    shown,
    toggleable: hidden > 0,
    toggle: () => setShown((value) => !value),
  }
}

/** The menu's groups: the reader's personal board apart, the private boards they own, and every other board. */
export function menuGroups(listed: DepartmentRowWire[]) {
  return {
    personal: listed.find((dept) => dept.personal),
    yours: listed.filter((dept) => dept.private && dept.owned && !dept.personal),
    others: listed.filter((dept) => !dept.personal && !(dept.private && dept.owned)),
  }
}
