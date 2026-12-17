import { useCallback, useMemo, useRef } from "react"
import type { WorkItemCompactWire, WorkItemStatusWire, WorkItemTreeNodeWire } from "@/lib/api"
import { useBoardCardMenu, type BoardCardMenuOptions, type CardAnchors } from "../board/card-menu"
import { useCardSubBoard } from "../board/use-card-sub-board"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import type { OpenTodoFromClick } from "./task-frame"
import { PENDING_SUBTASK_PREFIX } from "./use-subtask-mutations"

/* Right-click (or Shift+F10 / the Menu key on a focused title) a sub-task in the Todo page's list: the board card's own
 * menu (board/card-menu.tsx), over the rows the list shows, so a sub-task is opened, dispatched, moved and viewed as a
 * board of its own from here as it is from the board. "View as board" opens the sub-task's sub-Todos as a tab, as it does
 * on the board (use-card-sub-board.ts), never as the pop-up the section's own button opens.
 *
 * Keep on Home and the sprint rows are left out: a sub-task in the Todo's tree carries neither flag, so the rows could
 * not say what they would do. */

/** What the row and the menu agree on: the data attributes that mark a sub-task and its title, so no board styling or board drag reads a row. */
export const SUBTASK_ANCHORS: CardAnchors = { card: "data-subtask-card", open: "data-subtask-card-open" }

/** Sub-Todos at every level under a node, and how many of those are not yet done or cancelled. */
function descendantCounts(node: WorkItemTreeNodeWire): { total: number; open: number } {
  let total = 0
  let open = 0
  const walk = (children: WorkItemTreeNodeWire[]) => {
    for (const child of children) {
      total += 1
      if (child.status !== "done" && child.status !== "cancelled") open += 1
      walk(child.children ?? [])
    }
  }
  walk(node.children ?? [])
  return { total, open }
}

export function useSubTaskMenu({ rows, onOpenChild, onChildStatus, dispatch, dispatchLater }: {
  rows: WorkItemTreeNodeWire[]
  onOpenChild: OpenTodoFromClick
  onChildStatus: (childId: string, status: WorkItemStatusWire, cascade?: boolean) => void
  dispatch?: BoardCardMenuOptions["dispatch"]
  dispatchLater?: BoardCardMenuOptions["dispatchLater"]
}) {
  const { operatorControls } = useTodoCapabilities()
  const openSubBoard = useCardSubBoard()
  const listRef = useRef<HTMLDivElement>(null)

  const { itemsByStatus, counts } = useMemo(() => {
    const byStatus: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {}
    const byId = new Map<string, { total: number; open: number }>()
    for (const row of rows) {
      // A sub-task still being created has no id the gateway knows.
      if (row.id.startsWith(PENDING_SUBTASK_PREFIX)) continue
      ;(byStatus[row.status] ??= []).push(row)
      byId.set(row.id, descendantCounts(row))
    }
    return { itemsByStatus: byStatus, counts: byId }
  }, [rows])

  const menu = useBoardCardMenu({
    itemsByStatus,
    // The menu is the operator's: a member's sub-task list has none of its controls, as a member's board has none.
    enabled: operatorControls,
    anchors: SUBTASK_ANCHORS,
    scope: useCallback(() => listRef.current, []),
    openChildrenOf: useCallback((id: string) => counts.get(id)?.open ?? 0, [counts]),
    subTodosOf: useCallback((id: string) => counts.get(id)?.total ?? 0, [counts]),
    onViewAsBoard: openSubBoard,
    onOpen: useCallback((id: string) => onOpenChild(id), [onOpenChild]),
    onMove: useCallback((item: WorkItemCompactWire, to: WorkItemStatusWire, options?: { cascade?: boolean }) => onChildStatus(item.id, to, options?.cascade), [onChildStatus]),
    dispatch,
    dispatchLater,
  })

  // The status and assignee pickers open inside their row, and a press in them is theirs, not the row's.
  const inPicker = (event: React.SyntheticEvent) => (event.target as HTMLElement).closest('[role="menu"]') !== null
  return {
    listRef,
    menu: menu.menu,
    onContextMenu: (event: React.MouseEvent) => { if (!inPicker(event)) menu.onContextMenu(event) },
    onKeyDown: (event: React.KeyboardEvent) => { if (!inPicker(event)) menu.onKeyDown(event) },
  }
}
