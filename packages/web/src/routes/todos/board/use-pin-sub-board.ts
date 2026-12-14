import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { usePinTodoBoardTab } from "@/components/chat/file-open-context"
import { useMember } from "@/hooks/use-principal"
import { todoBoardTabHref } from "@/lib/todos-tab-entry"
import { useCanHoldTab } from "@/lib/tab-layout-width"

/** The pop-up's "Pin as tab": pins the sub-board in the chat layout when the pop-up is inside one (the pop-up closes, the
 *  tab is in front). Whether it is offered there is the layout's opener's to say, not the window's width: it is offered
 *  until the opener refuses, whether that was here (`pinRefused`, the pop-up only opened because the layout would not take
 *  the tab) or at a press of the action. Outside any layout it asks the chat route for the tab with a one-shot link
 *  (lib/todos-tab-entry.ts), which only a window the chat page lays out with tabs (lib/tab-layout-width.ts) can take, so
 *  there it follows that width rule. A board member has no chat layout at all (the chat route is the operator's), so the
 *  link would only throw away the page they are on: no such action for them either. */
export function usePinSubBoard(rootId: string, onClose: () => void, pinRefused = false): (() => void) | undefined {
  const pinInLayout = usePinTodoBoardTab()
  const navigate = useNavigate()
  const canHoldTab = useCanHoldTab()
  const member = useMember() !== null
  const [refusedHere, setRefusedHere] = useState<string | null>(null)
  const refused = pinRefused || refusedHere === rootId
  return useMemo(() => {
    if (member) return undefined
    if (!pinInLayout) return canHoldTab ? () => void navigate(todoBoardTabHref(rootId)) : undefined
    if (refused) return undefined
    return () => {
      if (pinInLayout(rootId)) onClose()
      else setRefusedHere(rootId)
    }
  }, [canHoldTab, member, pinInLayout, navigate, refused, rootId, onClose])
}
