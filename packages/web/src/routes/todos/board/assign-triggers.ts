import { createContext, useContext } from "react"
import type { WorkItemCompactWire } from "@/lib/api"
import { isClosedStatus } from "./status-scope"

/* What a card or row needs to know to draw its assignee circle as the button that opens the assign menu (assign-menu.tsx). Kept
 * apart from the menu so a card pulls in none of the menu's code. */

/** Whether a Todo may be assigned from the board: a closed one (done or cancelled) is read-only. */
export const canAssignFromBoard = (item: Pick<WorkItemCompactWire, "status">): boolean => !isClosedStatus(item.status)

/** Whether a member's press on an employee circle has a choice behind it: not where a company employee holds the Todo ("Added before"),
 *  which the gateway lets a member only comment on. The operator's circle always has one. */
export const circleHasChoice = (item: Pick<WorkItemCompactWire, "assignee" | "department" | "personalBoard" | "status">, byName: ReadonlyMap<string, { department?: string }>, member: boolean): boolean => {
  if (!member) return true
  // In progress it cannot be taken off, and a second holder would start nothing: nothing to choose.
  if (item.status === "executing") return false
  const agent = item.assignee && item.assignee !== "@operator" ? item.assignee : null
  return agent === null || (item.personalBoard === true && byName.get(agent)?.department === item.department)
}

/** Whether the surface around a card or row gives its assignee circle a menu to open. A boolean the board sets once, so no card
 *  re-renders for it. */
export const AssignTriggersContext = createContext(false)
export const useAssignTriggers = () => useContext(AssignTriggersContext)
