import type { ReactNode } from "react"
import { ChevronDown } from "@/components/ui/icon"
import type { Employee, WorkItemCommentWire } from "@/lib/api"
import { sessionIdFromActor } from "@/lib/session-tree-api"
import type { CommentThreadNode } from "../comment-thread"
import { formatRelativeTime } from "../util"
import { CommentAuthor, CommentAvatar } from "../attribution"
import { sessionRefLabel, useSessionDirectory } from "./session-ref"

/* A Todo's comment thread as one card: the root comment, then its replies stepped in under it.
 * The step is what says "reply", so nothing at the replies' level runs the card's full width. */

/** Where the replies start: past the root's avatar, so a reply's own avatar sits under the root's text. */
const REPLY_STEP = "pl-9 max-[700px]:pl-5"

export function CommentCard({ node, byName, open, onToggle, renderEntry }: {
  node: CommentThreadNode
  byName: Map<string, Employee>
  open: boolean
  onToggle: () => void
  renderEntry: (comment: WorkItemCommentWire, reply: boolean) => ReactNode
}) {
  const rootId = node.comment.id
  const listId = `comment-replies-${rootId}`
  return (
    <article data-testid={`comment-card-${rootId}`} className="min-w-0 rounded-[var(--radius-lg)] border border-[var(--separator)] bg-[var(--bg)] shadow-[var(--shadow-card)]">
      {renderEntry(node.comment, false)}
      {node.replies.length > 0 && (
        <>
          <RepliesToggle rootId={rootId} byName={byName} replies={node.replies} open={open} onToggle={onToggle} />
          {open && (
            <div id={listId} data-testid={listId} className={`flex flex-col gap-1 pb-2 ${REPLY_STEP}`}>
              {node.replies.map((reply) => renderEntry(reply, true))}
            </div>
          )}
        </>
      )}
    </article>
  )
}

/** The name in "last by": plain text, since a session link cannot sit inside the toggle. */
function LastBy({ comment, byName }: { comment: WorkItemCommentWire; byName: Map<string, Employee> }) {
  const directory = useSessionDirectory()
  const sessionId = sessionIdFromActor(comment.author)
  if (sessionId) return <>{sessionRefLabel(sessionId, directory, byName)}</>
  return <CommentAuthor comment={comment} byName={byName} />
}

function RepliesToggle({ rootId, byName, replies, open, onToggle }: {
  rootId: string
  byName: Map<string, Employee>
  replies: WorkItemCommentWire[]
  open: boolean
  onToggle: () => void
}) {
  // The newest reply, whatever order the thread lists them in (the Comments tab runs newest first).
  const last = replies.reduce((newest, reply) => (reply.createdAt > newest.createdAt ? reply : newest))
  // One face per author, the most recent voices first.
  const recent = [...replies].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const faces = [...new Map(recent.map((reply) => [reply.author, reply])).values()].slice(0, 3)
  const count = `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`
  return (
    <div className={`pb-1.5 pr-1.5 ${REPLY_STEP}`}>
      <button
        type="button"
        data-testid={`comment-replies-toggle-${rootId}`}
        aria-expanded={open}
        aria-controls={open ? `comment-replies-${rootId}` : undefined}
        onClick={onToggle}
        className="focus-outline flex min-h-10 max-w-full items-center gap-2 rounded-[var(--radius-md)] px-3.5 py-1.5 text-left text-[12px] font-semibold text-[var(--text-primary)] outline-none hover:bg-[var(--fill-tertiary)]"
      >
        <span aria-hidden className="flex flex-none -space-x-1">
          {faces.map((reply) => <CommentAvatar key={reply.author} comment={reply} />)}
        </span>
        <span data-testid={`comment-replies-summary-${rootId}`} className="min-w-0">
          {count} · last by <LastBy comment={last} byName={byName} /> {formatRelativeTime(last.createdAt)}
        </span>
        <ChevronDown size={13} aria-hidden className={`flex-none text-[var(--text-secondary)] transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>
    </div>
  )
}
