import { useCallback } from "react"
import { useNavigate } from "react-router-dom"
import { useOpenTodoBoardTab } from "@/components/chat/file-open-context"
import { todoBoardTabHref } from "@/lib/todos-tab-entry"

/** "View as board" on a board card: the card's sub-Todos as a `todo-board:` tab of the chat layout, never a pop-up. Inside the
 *  layout the tab opens there, and focusing it is an operator focus, so the history entry is the layout's to write. A board
 *  with no layout round it asks the chat route for the tab with its one-shot address (lib/todos-tab-entry.ts), a push, so
 *  Back returns to this board. A member's board offers no such action (board-page.tsx). */
export function useCardSubBoard(): (id: string) => void {
  const openTab = useOpenTodoBoardTab()
  const navigate = useNavigate()
  return useCallback(
    (id: string) => {
      if (openTab) openTab(id)
      else void navigate(todoBoardTabHref(id))
    },
    [openTab, navigate],
  )
}
