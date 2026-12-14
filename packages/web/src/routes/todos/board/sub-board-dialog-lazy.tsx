import { useEffect, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { usePinTodoBoardTab } from "@/components/chat/file-open-context"
import { useMember } from "@/hooks/use-principal"
import { todoBoardTabHref } from "@/lib/todos-tab-entry"

/* A Todo's sub-board is a `todo-board:` tab of the chat layout, at every width, and never a pop-up. This export is where the
 * Todo page asks for it, so it keeps its name and props and draws nothing:
 *
 * - inside the chat layout it opens the tab and closes itself;
 * - with no layout to ask (a page outside the workspace) it asks the chat route for the tab with its one-shot address
 *   (lib/todos-tab-entry.ts). That REPLACES the entry the page is on rather than pushing over it: the page's own close is a
 *   Back off the `?view=board` entry it pushed, which would land on that entry again and send you straight back here. The
 *   page unmounts as the route moves, so there is nothing left to close;
 * - a board member's app has no chat route (the address is their home), so for them it only closes. Their Todo page does
 *   not offer "View as board" at all (subtasks.tsx shows it only under a tab host); this is the guard behind that. */

const load = () => import("./sub-board-tab-view")

/** Starts fetching the `todo-board:` tab's chunk (the one DocView loads), so the tab draws at once when it opens. */
export function preloadSubBoardDialog(): void {
  void load().catch(() => {})
}

/** Props that start the fetch from the button that opens the sub-board. */
export const SUB_BOARD_PRELOAD = {
  onPointerEnter: preloadSubBoardDialog,
  onFocus: preloadSubBoardDialog,
  onTouchStart: preloadSubBoardDialog,
} as const

/** `closeOnOpenTodo` is the Todo page's, kept so its call is unchanged; there is no pop-up for it to say anything about. */
export function LazySubBoardDialog({ rootId, onClose }: { rootId: string; onClose: () => void; closeOnOpenTodo?: boolean }) {
  const openTab = usePinTodoBoardTab()
  const navigate = useNavigate()
  const member = useMember() !== null
  const asked = useRef<string | null>(null)
  const latestClose = useRef(onClose)
  latestClose.current = onClose
  useEffect(() => {
    if (asked.current === rootId) return
    asked.current = rootId
    if (openTab) {
      openTab(rootId)
      latestClose.current()
    } else if (member) {
      latestClose.current()
    } else {
      void navigate(todoBoardTabHref(rootId), { replace: true })
    }
  }, [openTab, member, navigate, rootId])
  return null
}
