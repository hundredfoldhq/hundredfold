import type { ReactNode } from "react"
import { ChevronDown } from "@/components/ui/icon"
import type { Employee, WorkItemCommentWire } from "@/lib/api"
import { threadReplies, type CommentThreadNode, type ThreadReply } from "../comment-thread"
import { formatRelativeTime } from "../util"
import { CommentAvatar, shownAuthorOf } from "../attribution"
import { CommentAuthorName } from "./comment-author-name"
import { AVATAR_SIZE, AVATAR_TOP, indentOf, replyLines, stepStopped, type ReplyLines, type ThreadGeometry } from "./thread-geometry"
import { JoinLine, PassingLine, StartLine } from "./thread-lines"

/* A Todo's comment thread: the top-level comment as a bubble, then one toggle, then every reply
 * at every depth, each a bubble stepped in under the comment it answers, with a thin line coming
 * down from that comment's avatar and turning in to each reply (thread-geometry.ts, thread-lines.tsx).
 * No card or border encloses the thread. */

/** The space above each reply. Inside the row, so the lines run through it unbroken. */
const ROW_GAP = 10
/** How far down the toggle's row its faces are centred. */
const TOGGLE_MIDDLE = 22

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
  const lines = replyLines(replies.map((reply) => reply.depth), geometry)
  return (
    <article data-testid={`comment-card-${rootId}`} className="min-w-0">
      <div className="relative min-w-0">
        {replies.length > 0 && <StartLine depth={0} top={0} geometry={geometry} />}
        {renderEntry(node.comment, { depth: 0, indent: 0 })}
      </div>
      {replies.length > 0 && (
        <>
          <RepliesToggle rootId={rootId} byName={byName} replies={replies.map((reply) => reply.comment)} open={open} onToggle={onToggle} geometry={geometry} />
          {open && (
            <div id={listId} data-testid={listId}>
              {replies.map((reply, i) => (
                <div
                  key={reply.comment.id}
                  data-testid={`comment-row-${reply.comment.id}`}
                  data-depth={reply.depth}
                  data-step-stopped={stepStopped(reply.depth, geometry) ? "" : undefined}
                  className="relative min-w-0"
                  style={{ paddingLeft: indentOf(reply.depth, geometry), paddingTop: ROW_GAP }}
                >
                  <RowLines depth={reply.depth} lines={lines[i]} geometry={geometry} />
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

function RowLines({ depth, lines, geometry }: { depth: number; lines: ReplyLines; geometry: ThreadGeometry }) {
  return (
    <>
      {lines.passing.map((level) => <PassingLine key={level} depth={level} geometry={geometry} />)}
      {lines.joins && <JoinLine depth={depth - 1} at={ROW_GAP + AVATAR_TOP + AVATAR_SIZE / 2} geometry={geometry} />}
      {lines.starts && <StartLine depth={depth} top={ROW_GAP} geometry={geometry} />}
    </>
  )
}

function placeOf(reply: ThreadReply, geometry: ThreadGeometry): EntryPlace {
  return { depth: reply.depth, indent: indentOf(reply.depth, geometry), repliedTo: reply.parent, stepStopped: stepStopped(reply.depth, geometry) }
}

function RepliesToggle({ rootId, byName, replies, open, onToggle, geometry }: {
  rootId: string
  byName: Map<string, Employee>
  /** Every reply under the top-level comment, at every depth. */
  replies: WorkItemCommentWire[]
  open: boolean
  onToggle: () => void
  geometry: ThreadGeometry
}) {
  // The newest reply, whatever order the thread lists them in (the Comments tab runs newest first).
  const last = replies.reduce((newest, reply) => (reply.createdAt > newest.createdAt ? reply : newest))
  // One face per author as shown (a member and their employee are two), the most recent voices first.
  const recent = [...replies].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const faces = [...new Map(recent.map((reply) => [shownAuthorOf(reply), reply])).entries()].slice(0, 3)
  const count = `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`
  return (
    <div className="relative pt-0.5" style={{ paddingLeft: indentOf(1, geometry) }}>
      {open && <PassingLine depth={0} geometry={geometry} />}
      <JoinLine depth={0} at={TOGGLE_MIDDLE} geometry={geometry} />
      <button
        type="button"
        data-testid={`comment-replies-toggle-${rootId}`}
        aria-expanded={open}
        aria-controls={open ? `comment-replies-${rootId}` : undefined}
        onClick={onToggle}
        className="focus-outline flex min-h-10 max-w-full items-center gap-2 rounded-[var(--radius-md)] pr-3 text-left text-[12px] font-semibold text-[var(--text-primary)] outline-none hover:bg-[var(--fill-tertiary)]"
      >
        <span aria-hidden className="flex flex-none -space-x-1">
          {faces.map(([shown, reply]) => <CommentAvatar key={shown} comment={reply} />)}
        </span>
        <span data-testid={`comment-replies-summary-${rootId}`} className="min-w-0">
          {count} · last by <CommentAuthorName comment={last} byName={byName} /> {formatRelativeTime(last.createdAt)}
        </span>
        <ChevronDown size={13} aria-hidden className={`flex-none text-[var(--text-secondary)] transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>
    </div>
  )
}
