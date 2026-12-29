import type { WorkItemDetailWire } from "@/lib/api"
import type { SessionTreeWire, TodoDispatchWire } from "@/lib/session-tree-api"

/**
 * The Dispatch verdict the rail renders: whichever answer the gateway computed last.
 *
 * `GET /api/work-items/:id` carries it, so the controls draw with the Todo. The session tree carries the same verdict
 * but is a whole-table read that arrives late; it wins only when its request started after the Todo's did (a session
 * started or finished while the page is open moves the verdict without a Todo event).
 *
 * Each answer is dated by when its request STARTED (`dispatchAsOf`, `fetchedAt`), never by when the cache entry was
 * last written: an event on another Todo, a local merge of a save, or a slow tree read that lands after a refetch all
 * rewrite or reorder cache writes without making the verdict newer. A gateway that predates the detail field leaves the
 * tree as the only source.
 */
export function freshestDispatch(detail: WorkItemDetailWire | undefined, tree: SessionTreeWire | undefined): TodoDispatchWire | undefined {
  const fromDetail = detail?.dispatch
  const fromTree = tree?.dispatch
  if (!fromDetail) return fromTree
  if (!fromTree) return fromDetail
  return (tree?.fetchedAt ?? 0) > (detail?.dispatchAsOf ?? 0) ? fromTree : fromDetail
}
