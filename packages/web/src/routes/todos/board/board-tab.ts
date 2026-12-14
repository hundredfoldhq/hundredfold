import { createContext, useContext } from "react"

/** The chat layout tab a board is drawn in (`todos:`, or a `todo-board:` tab), so what the board keeps as the tab's own
 *  state (layout `tabState`) is keyed to it. Null for a board drawn anywhere else (the sub-board pop-up). */
export const BoardTabContext = createContext<string | null>(null)

export function useBoardTabId(): string | null {
  return useContext(BoardTabContext)
}
