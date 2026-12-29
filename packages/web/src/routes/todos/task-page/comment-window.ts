import type { WorkItemCommentPageWire, WorkItemCommentWire } from "@/lib/api"

/* The Todo detail payload embeds the LAST comments of the thread; the comments
 * route serves from the START. So the page never has to re-request the tail it
 * was already handed — it asks for the window in front of it and unions the
 * two. Pure, so both halves of that arithmetic are testable on their own. */

/** The gateway clamps one comment page to 500 rows (COMMENT_PAGE_MAX_LIMIT). */
const PAGE_MAX = 500

/** The window of comments the embedded tail does not already carry: the tail is
 *  the last `n` of `total`, so what is missing is exactly `[0, total - n)`.
 *  `null` means the tail is the whole thread and there is nothing left to ask
 *  for. A gateway too old to embed a tail gets the whole first page, as before. */
export function commentHeadRequest(
  tail: WorkItemCommentPageWire | undefined,
): { limit: number; offset: number } | null {
  if (!tail) return { limit: PAGE_MAX, offset: 0 }
  const missing = tail.total - tail.comments.length
  return missing > 0 ? { limit: Math.min(PAGE_MAX, missing), offset: 0 } : null
}

/** Head window then embedded tail as one chronological list, each comment once.
 *  The windows overlap when a comment lands between the two requests — rows
 *  shift, ids do not — so the first sighting of an id keeps its place.
 *  `known` is the last complete list: it fills the hole between two windows that
 *  do not meet, and a comment either window carries is read from the window. */
export function mergeCommentPages(
  head: WorkItemCommentPageWire | undefined,
  tail: WorkItemCommentPageWire | undefined,
  known: WorkItemCommentWire[] = [],
): WorkItemCommentWire[] {
  const headRows = head?.comments ?? []
  const tailRows = tail?.comments ?? []
  const comments = new Map<string, WorkItemCommentWire>()
  for (const comment of [...headRows, ...known, ...tailRows]) comments.set(comment.id, comment)
  for (const comment of headRows) comments.set(comment.id, comment)
  return [...comments.values()]
}

/** Whether a merged list is the whole thread. It is not while the head is in
 *  flight, nor when a new comment has moved the tail on since the head was read:
 *  the comment that left the tail is then in neither window. */
export function isWholeThread(merged: WorkItemCommentWire[], tail: WorkItemCommentPageWire | undefined): boolean {
  return merged.length >= (tail?.total ?? 0)
}
