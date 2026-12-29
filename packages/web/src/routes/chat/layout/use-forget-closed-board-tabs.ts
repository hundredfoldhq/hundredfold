import { useEffect, useRef } from 'react'
import { clearBoardTabState } from '@/routes/todos/board/board-tab-state'
import { clearSubBoardTabState } from '@/routes/todos/board/sub-board-tab-state'
import { groupsOf, type SplitLayout } from './split-layout'
import { forgetBoardView } from './board-view'
import { isBoardTabId, parseTodoBoardTabId } from './tab-kind'

/** A board tab's stored record (a sub-board's depth and filters, a board's own filters) goes with the tab: closing it,
 * however it closes (the strip, close all, its chat's removal, eviction, a change of board), abandons it, and a tab
 * opened for the same board later starts afresh. A tab that merely moves between panes stays in the layout, so nothing
 * is cleared for it. */
export function useForgetClosedBoardTabs(layout: SplitLayout) {
  const previous = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const open = new Set(groupsOf(layout).flatMap((group) => group.tabs))
    for (const tabId of previous.current) {
      if (open.has(tabId)) continue
      const todoId = parseTodoBoardTabId(tabId)
      if (todoId) clearSubBoardTabState(todoId)
      else if (isBoardTabId(tabId)) {
        clearBoardTabState(tabId)
        forgetBoardView(tabId)
      }
    }
    previous.current = open
  }, [layout])
}
