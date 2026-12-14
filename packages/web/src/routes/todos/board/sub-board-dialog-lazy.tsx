import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { usePinTodoBoardTab } from "@/components/chat/file-open-context"
import { LoadBoundary, LoadingScrim } from "@/components/ui/lazy-overlay"

/* A Todo's sub-board opens as a `todo-board:` tab of the chat layout. This export is where every caller (a board card,
 * the Todo page) asks for it, so it decides: where the layout takes the tab, it opens it, closes itself and draws nothing.
 *
 * FALLBACK, retired by the phone's one-pane strip: where the layout cannot take a tab (a phone today) or there is no layout
 * at all, the sub-board is still the pop-up below. It carries the whole board, so it is a chunk of its own that loads when
 * the "View as board" button is hovered, focused or touched, and on a press if it has not: an inert scrim stands in until
 * it lands, and a chunk that cannot be fetched is reported on the notice surface and the pop-up closes. */

const load = () => import("./sub-board-dialog")
const SubBoardDialog = lazy(load)

/** Starts the fetch; a failed one is reported to whoever opens the pop-up, not here. */
export function preloadSubBoardDialog(): void {
  void load().catch(() => {})
}

/** Props that start the fetch from the button that opens the pop-up. */
export const SUB_BOARD_PRELOAD = {
  onPointerEnter: preloadSubBoardDialog,
  onFocus: preloadSubBoardDialog,
  onTouchStart: preloadSubBoardDialog,
} as const

/** How the layout answered for this Todo: `tab` (it opened as one), `refused` (the layout would not take it), `none` (there
 *  is no layout to ask), or null while undecided, so neither the pop-up nor its scrim flashes up before the tab opens. */
type TabAnswer = "tab" | "refused" | "none" | null

/** Asks the layout once per Todo whether it takes the sub-board as a tab, and closes this when it does. */
function useOpenedAsTab(rootId: string, onClose: () => void): TabAnswer {
  const openTab = usePinTodoBoardTab()
  const [opened, setOpened] = useState<{ rootId: string; tab: boolean } | null>(null)
  const asked = useRef<string | null>(null)
  const latestClose = useRef(onClose)
  latestClose.current = onClose
  useEffect(() => {
    if (!openTab || asked.current === rootId) return
    asked.current = rootId
    const tab = openTab(rootId)
    setOpened({ rootId, tab })
    if (tab) latestClose.current()
  }, [openTab, rootId])
  if (!openTab) return "none"
  if (opened?.rootId !== rootId) return null
  return opened.tab ? "tab" : "refused"
}

export function LazySubBoardDialog({ rootId, onClose, closeOnOpenTodo }: { rootId: string; onClose: () => void; closeOnOpenTodo?: boolean }) {
  const answer = useOpenedAsTab(rootId, onClose)
  if (answer === null || answer === "tab") return null
  return (
    <LoadBoundary what="The sub-board" onFailed={onClose}>
      <Suspense fallback={<LoadingScrim testId="sub-board-loading" />}>
        <SubBoardDialog rootId={rootId} onClose={onClose} closeOnOpenTodo={closeOnOpenTodo} pinRefused={answer === "refused"} />
      </Suspense>
    </LoadBoundary>
  )
}
