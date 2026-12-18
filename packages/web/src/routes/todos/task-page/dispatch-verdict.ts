import type { WorkItemDetailWire } from "@/lib/api"
import type { SessionTreeWire, TodoDispatchWire } from "@/lib/session-tree-api"

/**
 * The Dispatch verdict the rail renders, read from whichever answer the gateway gave last.
 *
 * `GET /api/work-items/:id` carries it, so the controls draw with the Todo. The session tree carries the same
 * verdict but is a whole-table read that arrives late; it only wins once it has answered after the detail did (a session
 * started or finished while the page is open moves the verdict without a Todo event). A gateway that predates the
 * detail field leaves the tree as the only source.
 */
export function dispatchOfDetail(detail: WorkItemDetailWire | undefined): TodoDispatchWire | undefined {
  return (detail as Partial<{ dispatch: TodoDispatchWire }> | undefined)?.dispatch
}

export function freshestDispatch(
  detail: WorkItemDetailWire | undefined,
  detailAt: number,
  tree: SessionTreeWire | undefined,
  treeAt: number,
): TodoDispatchWire | undefined {
  const fromDetail = dispatchOfDetail(detail)
  const fromTree = tree?.dispatch
  if (!fromDetail) return fromTree
  if (!fromTree) return fromDetail
  return treeAt > detailAt ? fromTree : fromDetail
}
