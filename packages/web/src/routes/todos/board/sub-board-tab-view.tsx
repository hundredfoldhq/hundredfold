import { useMemo } from "react"
import { todoBoardTabId } from "@/routes/chat/layout/core-tab-ids"
import { TodoBoard } from "./board-page"
import { BoardTabContext } from "./board-tab"
import { SubBoardLocationProvider, type SubBoardStore } from "./sub-board-location"
import { useSubBoardRoot } from "./sub-board-root"
import { useSubBoardTabState } from "./sub-board-tab-state"

/** A tab whose Todo is gone, or not one this person can see: calm, and the tab stays closable and unpinnable from its strip. */
function Unavailable({ page }: { page: boolean }) {
  const Title = page ? "h1" : "p"
  return (
    <div role="status" data-testid="sub-board-tab-unavailable" className="flex flex-1 flex-col items-center justify-center gap-1.5 p-8 text-center">
      <Title className="text-[length:var(--text-subheadline)] font-medium text-[var(--text-secondary)]">This Todo&apos;s board isn&apos;t available</Title>
      <p className="max-w-sm text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
        {page ? "It may have been removed, or you may not be able to see it." : "It may have been removed, or you may not be able to see it. You can close or unpin this tab."}
      </p>
    </div>
  )
}

function Body({ todoId, page }: { todoId: string; page: boolean }) {
  const { missing } = useSubBoardRoot({ kind: "subtree", rootId: todoId, depth: "children" })
  return missing ? <Unavailable page={page} /> : <TodoBoard embedded pageHeading={page} />
}

/** A Todo's sub-board as a chat layout tab: the board over the sub-board location (sub-board-location.tsx) with its depth
 *  and filters kept in the tab's own stored record, so a reload brings it back where it was. Lazily loaded by DocView, so the
 *  chat pays for none of it until the tab opens. */
export default function SubBoardTabView({ todoId, page = false }: { todoId: string; /** Drawn as a page of its own (a board member's), not a layout tab: no tab to close or unpin. */ page?: boolean }) {
  const { state, setDepth, setSearch } = useSubBoardTabState(todoId)
  const store = useMemo<SubBoardStore>(() => ({ ...state, setDepth, setSearch }), [state, setDepth, setSearch])
  return (
    <div data-testid="sub-board-tab-view" className="relative flex h-full min-h-0 flex-1 flex-col">
      {/* A card opens its Todo as a tab where the layout takes one. */}
      <BoardTabContext.Provider value={todoBoardTabId(todoId)}>
        <SubBoardLocationProvider rootId={todoId} store={store}>
          <Body todoId={todoId} page={page} />
        </SubBoardLocationProvider>
      </BoardTabContext.Provider>
    </div>
  )
}
