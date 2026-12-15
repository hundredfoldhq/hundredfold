import { createContext, useContext } from "react"
import type { WorkItemCompactWire } from "@/lib/api"
import { isClosedStatus } from "./status-scope"

/* What a card or row needs to know to draw its assignee circle as the button that opens the assign menu (assign-menu.tsx). Kept
 * apart from the menu so a card pulls in none of the menu's code. */

/** Whether a Todo may be assigned from the board: a closed one (done or cancelled) is read-only. */
export const canAssignFromBoard = (item: Pick<WorkItemCompactWire, "status">): boolean => !isClosedStatus(item.status)

/** Whether the surface around a card or row gives its assignee circle a menu to open. A boolean the board sets once, so no card
 *  re-renders for it. */
export const AssignTriggersContext = createContext(false)
export const useAssignTriggers = () => useContext(AssignTriggersContext)
