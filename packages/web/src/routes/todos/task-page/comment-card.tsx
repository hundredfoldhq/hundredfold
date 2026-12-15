import type { ReactNode } from "react"
import { ChevronDown } from "@/components/ui/icon"
import type { Employee, WorkItemCommentWire } from "@/lib/api"
import { sessionIdFromActor } from "@/lib/session-tree-api"
import { threadReplies, type CommentThreadNode, type ThreadReply } from "../comment-thread"
import { formatRelativeTime } from "../util"
import { CommentAuthor, CommentAvatar } from "../attribution"
import { sessionRefLabel, useSessionDirectory } from "./session-ref"
import { indentOf, stepStopped, type ThreadGeometry } from "./thread-geometry"

/* A Todo's comment thread: the top-level comment as a bubble, then one toggle, then every reply
 * at every depth, each a bubble stepped in under the comment it answers (thread-geometry.ts). No
 * card, border or rail encloses the thread; the step is what says "reply". */

export interface EntryPlace {
  /** 0 for the top-level comment, 1 for a direct reply, and so on, however deep. */
  depth: number
  /** Where the bubble starts, in px from the thread's left edge. */
  indent: number
  /** The comment this one answers. None for the top-level comment. */
  repliedTo?: WorkItemCommentWire
  /** From the point where the step stopped growing: the position no longer says whom it answers, so a line has to. */
  stepStopped?: boolean
}

export function CommentCard({ node, byName, open, onToggle, geometry, renderEntry }: {
  node: CommentThreadNode
  byName: Map<string, Employee>
  open: boolean
  onToggle: () => void
  geometry: ThreadGeometry
  renderEntry: (comment: WorkItemCommentWire, place: EntryPlace) => ReactNode
}) {
  const rootId = node.comment.id
  const listId = `comment-replies-${rootId}`
  // Only read while the thread is open, but the toggle's count and "last by" need every level either way.
  const replies = threadReplies(node)
  return (
    <article data-testid={`comment-card-${rootId}`} className="min-w-0">
      {renderEntry(node.comment, { depth: 0, indent: 0 })}
      {replies.length > 0 && (
        <>
          <RepliesToggle rootId={rootId} byName={byName} replies={replies.map((reply) => reply.comment)} open={open} onToggle={onToggle} indent={indentOf(1, geometry)} />
          {open && (
            <div id={listId} data-testid={listId} className="flex flex-col gap-2">
              {replies.map((reply) => (
                <div
                  key={reply.comment.id}
                  data-testid={`comment-row-${reply.comment.id}`}
                  data-depth={reply.depth}
                  data-step-stopped={stepStopped(reply.depth, geometry) ? "" : undefined}
                  className="min-w-0"
                  style={{ marginLeft: indentOf(reply.depth, geometry) }}
                >
                  {renderEntry(reply.comment, placeOf(reply, geometry))}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </article>
  )
}

function placeOf(reply: ThreadReply, geometry: ThreadGeometry): EntryPlace {
  return { depth: reply.depth, indent: indentOf(reply.depth, geometry), repliedTo: reply.parent, stepStopped: stepStopped(reply.depth, geometry) }
}

/** The name in "last by": plain text, since a session link cannot sit inside the toggle. */
function LastBy({ comment, byName }: { comment: WorkItemCommentWire; byName: Map<string, Employee> }) {
  const directory = useSessionDirectory()
  const sessionId = sessionIdFromActor(comment.author)
  if (sessionId) return <>{sessionRefLabel(sessionId, directory, byName)}</>
  return <CommentAuthor comment={comment} byName={byName} />
}

function RepliesToggle({ rootId, byName, replies, open, onToggle, indent }: {
  rootId: string
  byName: Map<string, Employee>
  /** Every reply under the top-level comment, at every depth. */
  replies: WorkItemCommentWire[]
  open: boolean
  onToggle: () => void
  indent: number
}) {
  // The newest reply, whatever order the thread lists them in (the Comments tab runs newest first).
  const last = replies.reduce((newest, reply) => (reply.createdAt > newest.createdAt ? reply : newest))
  // One face per author, the most recent voices first.
  const recent = [...replies].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const faces = [...new Map(recent.map((reply) => [reply.author, reply])).values()].slice(0, 3)
  const count = `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`
  return (
    <div className="pb-1 pt-0.5" style={{ marginLeft: indent }}>
      <button
        type="button"
        data-testid={`comment-replies-toggle-${rootId}`}
        aria-expanded={open}
        aria-controls={open ? `comment-replies-${rootId}` : undefined}
        onClick={onToggle}
        className="focus-outline flex min-h-10 max-w-full items-center gap-2 rounded-[var(--radius-md)] pr-3 text-left text-[12px] font-semibold text-[var(--text-primary)] outline-none hover:bg-[var(--fill-tertiary)]"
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
