import { useMemo, useState } from "react"
import { skipToken, useQuery } from "@tanstack/react-query"
import { api, type WorkItemCommentPageWire, type WorkItemCommentWire, type WorkItemDetailWire } from "@/lib/api"
import { commentHeadRequest, isWholeThread, mergeCommentPages } from "./comment-window"

/* Every comment of a Todo, oldest first, for the Comments and Activity tabs: the
 * tail the detail payload carries, completed by one read of what is in front of
 * it. A new comment moves the tail on by one, so the head has to grow by one too:
 * the size of the window is in the query key, so a moved tail asks for its own
 * head. Until that lands, the last complete list fills the hole between the two.
 * Without it the comment in the hole would vanish, and the replies under it would
 * jump to another place in their thread. */

export function useTodoComments(detail: WorkItemDetailWire | undefined): {
  comments: WorkItemCommentWire[]
  /** Whether the head has been read, or there is none to read. */
  settled: boolean
} {
  const id = detail?.workItem.id ?? ""
  const head = detail ? commentHeadRequest(detail.comments) : null
  // Unseeded: skipToken means a short thread never refetches, so a seed would freeze at first paint and outlive a delete.
  const query = useQuery({
    queryKey: ["work-item-comments", id, head?.limit ?? 0],
    queryFn: head ? () => api.listWorkItemComments(id, head) : skipToken,
    staleTime: 10_000,
  })
  return { comments: useUnbrokenList(id, query.data, detail?.comments), settled: !head || query.isFetched }
}

/** The two windows as one list, with the last complete list filling the hole when they do not meet. */
function useUnbrokenList(id: string, head: WorkItemCommentPageWire | undefined, tail: WorkItemCommentPageWire | undefined): WorkItemCommentWire[] {
  const merged = useMemo(() => mergeCommentPages(head, tail), [head, tail])
  const whole = isWholeThread(merged, tail)
  const [last, setLast] = useState({ id, comments: merged })
  // Kept while rendering, not in an effect, so the render that loses a comment already has the list that held it.
  if (last.id !== id || (whole && last.comments !== merged)) setLast({ id, comments: merged })
  const known = last.id === id ? last.comments : undefined
  return useMemo(() => (whole ? merged : mergeCommentPages(head, tail, known)), [whole, merged, head, tail, known])
}
