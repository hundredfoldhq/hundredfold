import type { WorkItemCommentWire } from "@/lib/api"

/* The pure comment-tree builder. The sheet-era CommentThread component retired with the detail
 * sheet at the stage-C cutover; the Comments tab draws each node as one bubble
 * (task-page/comment-card.tsx). The gateway flattens every reply to its thread root in
 * `parentCommentId` and keeps the comment it really answered in `repliedToId`
 * (work-items/comment-meta.ts), so the depth is rebuilt here from `repliedToId`, falling back to
 * `parentCommentId` for a reply from before that was recorded or whose answered comment is not
 * loaded. There is no depth limit, and nothing here recurses, so a very long chain cannot overflow
 * the stack. commentThreads in task-page/activity-feed.ts orders the result newest first. */

export interface CommentThreadNode {
  comment: WorkItemCommentWire
  replies: CommentThreadNode[]
}

/** A reply in its thread, in reading order, with how far down it sits and the comment it answers. */
export interface ThreadReply {
  comment: WorkItemCommentWire
  /** 1 for a direct reply to the top-level comment. */
  depth: number
  parent: WorkItemCommentWire
}

/** The comment a reply sits under: the one it answered when that is loaded, else its thread root, else none. */
function candidateParents(comment: WorkItemCommentWire, byId: Map<string, WorkItemCommentWire>): string[] {
  const seen: string[] = []
  for (const id of [comment.repliedToId, comment.parentCommentId]) {
    if (id && id !== comment.id && byId.has(id) && !seen.includes(id)) seen.push(id)
  }
  return seen
}

function earliest(a: WorkItemCommentWire, b: WorkItemCommentWire): WorkItemCommentWire {
  const order = a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
  return order <= 0 ? a : b
}

/** Whether walking up from `from` meets `target`, in at most `limit` steps (another cycle ends the walk without a hit). */
function climbsTo(from: string, target: string, parentOf: Map<string, string | null>, limit: number): boolean {
  let at: string | null | undefined = from
  for (let step = 0; at && step <= limit; step += 1) {
    if (at === target) return true
    at = parentOf.get(at)
  }
  return false
}

/** Breaks every cycle in the parent links by lifting one member out of it: the earliest written, which is where the
 *  conversation began. The member goes under its thread root when that is safe, else stands as a top-level comment. */
function breakCycles(comments: WorkItemCommentWire[], byId: Map<string, WorkItemCommentWire>, parentOf: Map<string, string | null>) {
  const state = new Map<string, 1 | 2>()
  for (const start of comments) {
    if (state.has(start.id)) continue
    const path: string[] = []
    let at: string | null | undefined = start.id
    while (at && !state.has(at)) {
      state.set(at, 1)
      path.push(at)
      at = parentOf.get(at)
    }
    if (at && state.get(at) === 1) {
      const members = path.slice(path.indexOf(at))
      const head = members.map((id) => byId.get(id)!).reduce(earliest)
      parentOf.set(head.id, null)
      const alternative = candidateParents(head, byId).find((id) => !members.includes(id) && !climbsTo(id, head.id, parentOf, comments.length))
      if (alternative) parentOf.set(head.id, alternative)
    }
    for (const id of path) state.set(id, 2)
  }
}

/** Group a comment list into top-level nodes, each with its replies at every depth, in the order given.
 *  A reply whose parent is not loaded stands as a top-level comment, so no comment disappears; a cycle or a
 *  self-reference is broken rather than followed. A deleted comment keeps its place, so its replies stay under it. */
export function buildCommentTree(comments: WorkItemCommentWire[]): CommentThreadNode[] {
  const byId = new Map<string, WorkItemCommentWire>()
  const unique: WorkItemCommentWire[] = []
  for (const comment of comments) {
    if (byId.has(comment.id)) continue
    byId.set(comment.id, comment)
    unique.push(comment)
  }
  const parentOf = new Map<string, string | null>(unique.map((comment) => [comment.id, candidateParents(comment, byId)[0] ?? null]))
  breakCycles(unique, byId, parentOf)
  const nodes = new Map<string, CommentThreadNode>(unique.map((comment) => [comment.id, { comment, replies: [] }]))
  const roots: CommentThreadNode[] = []
  for (const comment of unique) {
    const node = nodes.get(comment.id)!
    const parent = parentOf.get(comment.id)
    if (parent) nodes.get(parent)!.replies.push(node)
    else roots.push(node)
  }
  return roots
}

/** Every reply under a top-level comment, depth first: a reply's own replies directly under it, before its next sibling. */
export function threadReplies(root: CommentThreadNode): ThreadReply[] {
  const out: ThreadReply[] = []
  const stack = [...root.replies].reverse().map((node) => ({ node, depth: 1, parent: root.comment }))
  for (let item = stack.pop(); item; item = stack.pop()) {
    out.push({ comment: item.node.comment, depth: item.depth, parent: item.parent })
    for (let i = item.node.replies.length - 1; i >= 0; i -= 1) {
      stack.push({ node: item.node.replies[i], depth: item.depth + 1, parent: item.node.comment })
    }
  }
  return out
}
