import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  api,
  type Employee,
  type WorkItemAttachmentWire,
  type WorkItemCommentWire,
  type WorkItemDetailWire,
} from "@/lib/api"
import { operatorSafeTodoError } from "@/lib/todos"
import { invalidateTodoComments } from "../use-todo-comment"
import { useTodoComments } from "./use-todo-comments"
import { CommentCard } from "./comment-card"
import { CommentComposer } from "./comment-composer"
import { CommentEntry } from "./comment-entry"
import { COMMENT_COLLAPSE_THRESHOLD } from "./comment-body"
import { onComposerFocusRequest, takeComposerFocus } from "./composer-focus"
import { commentThreads, threadRootIds } from "./activity-feed"
import { useThreadGeometry } from "./thread-geometry"
import { useCommentDraft } from "./comment-draft"
import { commentPowers } from "@/lib/todo-capabilities"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import { useMember } from "@/hooks/use-principal"
import type { CreatorReader } from "../visibility-hint"
import { raiseNotice } from "@/lib/notices"

/* The Comments tab: the composer on desktop, then every thread, newest first; a thread's replies,
 * at every depth, run newest first among siblings, each under the comment it answers. (The file
 * keeps its old name from when comments and history shared one feed; the history is history.tsx.)
 * Every comment is a speech bubble and replies step in under it (comment-card.tsx,
 * thread-geometry.ts). On desktop a reply is written in a composer of its own, right under the
 * comment it answers; a phone has one composer, fixed at the bottom, for both. */

export { COMMENT_COLLAPSE_THRESHOLD }

export function CommentsSection({
  detail,
  byName,
  mobile,
  barHidden = false,
  isDark = true,
  visibleToMembers = false,
  creatorReader = null,
  focusCommentId = null,
  onCommentFocused,
}: {
  detail: WorkItemDetailWire
  byName: Map<string, Employee>
  mobile: boolean
  /** The phone's fixed composer is out of the way, its draft kept. */
  barHidden?: boolean
  isDark?: boolean
  /** The board has members: what is written here is read by them. */
  visibleToMembers?: boolean
  /** An open Todo a board member created: they read what is written here, wherever the Todo now sits. */
  creatorReader?: CreatorReader | null
  /** A comment to bring into view on arrival (the Files tab's link to the comment that carries a file). */
  focusCommentId?: string | null
  /** Called once the comment was brought into view, or turned out not to be in the thread. */
  onCommentFocused?: () => void
}) {
  const qc = useQueryClient()
  const id = detail.workItem.id
  const { comments, settled: commentsSettled } = useTodoComments(detail)
  const attachmentsQuery = useQuery({
    queryKey: ["work-item-attachments", id],
    queryFn: async () => (await api.listWorkItemAttachments(id)).attachments,
    staleTime: 10_000,
  })
  const attachmentsByComment = useMemo(() => {
    const map = new Map<string, WorkItemAttachmentWire[]>()
    for (const attachment of attachmentsQuery.data ?? []) {
      if (!attachment.commentId) continue
      const list = map.get(attachment.commentId) ?? []
      list.push(attachment)
      map.set(attachment.commentId, list)
    }
    return map
  }, [attachmentsQuery.data])

  const commentsById = useMemo(() => new Map(comments.map((c) => [c.id, c])), [comments])
  const threads = useMemo(() => commentThreads(comments), [comments])
  // Which thread's fold holds a comment, at any depth: the fold is one per top-level comment.
  const rootOf = useMemo(() => threadRootIds(threads), [threads])
  const [threadsRef, geometry] = useThreadGeometry()

  // Kept per Todo outside this tab, like each composer's draft, so a reply being written survives a switch to another tab.
  const [replyTo, setReplyTo] = useCommentDraft<WorkItemCommentWire | null>(`${id}:reply-to`, null)
  // Which threads have their replies open, kept like the draft so a tab switch does not fold them.
  const [openThreads, setOpenThreads] = useCommentDraft<string[]>(`${id}:open-threads`, [])
  const openThread = (rootId: string) => setOpenThreads((open) => (open.includes(rootId) ? open : [...open, rootId]))
  const toggleThread = (rootId: string) =>
    setOpenThreads((open) => (open.includes(rootId) ? open.filter((other) => other !== rootId) : [...open, rootId]))

  // Brings the linked comment into view once it is rendered: the older part of a long thread loads after first paint, so a miss waits for it.
  const [flashId, setFlashId] = useState<string | null>(null)
  useEffect(() => {
    if (!focusCommentId) return
    if (!commentsById.has(focusCommentId)) {
      if (commentsSettled) onCommentFocused?.()
      return
    }
    // A reply, at any depth, sits in its thread's folded list: open the thread first, and come back once it renders.
    const rootId = rootOf.get(focusCommentId)
    if (rootId && rootId !== focusCommentId && !openThreads.includes(rootId)) {
      openThread(rootId)
      return
    }
    const element = document.querySelector(`[data-testid="activity-comment-${focusCommentId}"]`)
    element?.scrollIntoView?.({ block: "center" })
    setFlashId(focusCommentId)
    onCommentFocused?.()
  }, [focusCommentId, commentsById, rootOf, commentsSettled, onCommentFocused, openThreads])
  useEffect(() => {
    if (!flashId) return
    const timer = window.setTimeout(() => setFlashId(null), 1800)
    return () => window.clearTimeout(timer)
  }, [flashId])
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const replyRef = useRef<HTMLTextAreaElement>(null)

  const invalidate = () => invalidateTodoComments(qc, id)

  const caps = useTodoCapabilities()
  const memberId = useMember()?.user.id ?? null

  // Comment edit/delete carried over from the retired sheet (stage-B review
  // disposition b): edit only what the operator authored, delete anything —
  // the gateway enforces the same authority server-side.
  const editComment = useMutation({
    mutationFn: ({ commentId, body }: { commentId: string; body: string }) =>
      api.editWorkItemComment(id, commentId, body),
    onError: (error) => raiseNotice({ level: "error", title: operatorSafeTodoError(error, "Couldn't save the comment") }),
    onSettled: invalidate,
  })
  const removeComment = useMutation({
    mutationFn: (commentId: string) => api.deleteWorkItemComment(id, commentId),
    onError: (error) => raiseNotice({ level: "error", title: operatorSafeTodoError(error, "Couldn't delete the comment") }),
    onSettled: invalidate,
  })
  const commentBusy = editComment.isPending || removeComment.isPending
  const commentActions = (comment: WorkItemCommentWire) => {
    const powers = commentPowers(caps, comment, memberId)
    return {
      onEdit: powers.edit ? (body: string) => editComment.mutate({ commentId: comment.id, body }) : undefined,
      onDelete: powers.remove ? () => removeComment.mutate(comment.id) : undefined,
      busy: commentBusy,
    }
  }

  // The reply's own box opens under the comment, which may be near the foot of the pane: focusing it brings it into view.
  const startReply = (target: WorkItemCommentWire) => {
    setReplyTo(target)
    if (!mobile) requestAnimationFrame(() => {
      replyRef.current?.focus({ preventScroll: true })
      replyRef.current?.closest("[data-reply-box]")?.scrollIntoView?.({ block: "nearest" })
    })
  }
  // The box goes once a reply is sent or cancelled: on desktop the keyboard goes back to the comment's Reply button, not to the top of the page.
  const leaveReply = (answered: WorkItemCommentWire) => {
    if (!mobile) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="activity-reply-${answered.id}"]`)?.focus({ preventScroll: true }))
  }
  const stopReply = () => {
    if (replyTo) leaveReply(replyTo)
    setReplyTo(null)
  }
  // A reply lands inside its thread's fold: open it, so the writer sees what was sent.
  const onSent = (answered: WorkItemCommentWire | null) => {
    if (!answered) return
    setReplyTo((current) => (current?.id === answered.id ? null : current))
    leaveReply(answered)
    openThread(rootOf.get(answered.id) ?? answered.parentCommentId ?? answered.id)
  }
  /** A failed reply's text is back under its comment: open that box again, unless another reply, or on the phone's one bar a new comment, has been started since. */
  const onRestored = (answered: WorkItemCommentWire | null) => {
    if (!answered || (mobile && composerRef.current?.value.trim())) return
    setReplyTo((current) => current ?? answered)
  }
  // A move into Blocked asks for the composer, whether this thread mounts after the ask or was
  // already on screen; the textarea is absent for a reader who cannot comment, and hidden while the phone's
  // bar stands aside, so the ask waits.
  const composerHidden = mobile && barHidden
  useEffect(() => {
    const take = () => { if (!composerHidden && composerRef.current && takeComposerFocus(id)) composerRef.current.focus() }
    take()
    return onComposerFocusRequest((requested) => { if (requested === id) take() })
  }, [id, caps.comment, composerHidden])

  // The fixed bar's height (a longer draft, a reply row or staged files grow it): the thread keeps
  // that much room below its last row so the row can scroll clear. Zero while the bar is hidden.
  const barRef = useRef<HTMLDivElement>(null)
  const [barHeight, setBarHeight] = useState(0)
  const barShown = mobile && caps.comment && !barHidden
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!barShown || !bar) { setBarHeight(0); return }
    const measure = () => setBarHeight(Math.ceil(bar.getBoundingClientRect().height))
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [barShown])

  const personal = detail.workItem.personalBoard === true
  const composer = { workItemId: id, byName, visibleToMembers, creatorReader, personal, onSent, onRestored }
  const mainComposer = (
    <CommentComposer {...composer} phone={mobile} replyTo={mobile ? replyTo : null} onCancelReply={stopReply} textareaRef={composerRef} />
  )
  const replyBoxFor = (entry: WorkItemCommentWire) => caps.comment && !mobile && replyTo?.id === entry.id && (
    <div data-reply-box data-testid={`reply-box-${entry.id}`} className="scroll-my-4 pt-2">
      <CommentComposer key={entry.id} {...composer} inThread replyTo={replyTo} onCancelReply={stopReply} textareaRef={replyRef} />
    </div>
  )

  /* The mobile composer uses the same card anatomy as desktop, fixed above
   * the safe area while the task-page takeover hides the tab bar. */
  const mobileBar = (
    <div
      ref={barRef}
      data-testid="task-composer-mobile"
      hidden={barHidden}
      className="fixed inset-x-[var(--window-card-inset)] bottom-[var(--window-card-inset)] z-20 rounded-b-[var(--window-card-radius)] px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2.5"
      style={{
        background: "linear-gradient(to bottom, transparent, var(--bg) 18%)",
      }}
    >
      {mainComposer}
    </div>
  )

  return (
    <div data-testid="task-comments" className="pt-2">
      {/* Desktop: the composer heads the list, so a new comment lands right under it. Mobile owns
          the viewport bottom above the safe area. */}
      {!caps.comment ? null : !mobile ? (
        <div className="pb-3 pt-1" data-testid="task-composer">
          {mainComposer}
        </div>
      ) : (
        mobileBar
      )}

      {threads.length === 0 && <p className="py-2 text-[13px] text-[var(--text-tertiary)]">No comments yet.</p>}
      <div ref={threadsRef} data-testid="comment-threads" className="flex flex-col gap-5 px-4 max-[700px]:px-1">
        {threads.map((node) => (
          <CommentCard
            key={node.comment.id}
            node={node}
            byName={byName}
            open={openThreads.includes(node.comment.id)}
            onToggle={() => toggleThread(node.comment.id)}
            geometry={geometry}
            renderEntry={(entry, place) => (
              <CommentEntry
                key={entry.id}
                comment={entry}
                byName={byName}
                isDark={isDark}
                attachments={attachmentsByComment.get(entry.id) ?? []}
                workItemId={id}
                flash={flashId === entry.id}
                repliedTo={place.repliedTo}
                showRepliedTo={place.stepStopped}
                replyBox={replyBoxFor(entry)}
                onReply={caps.comment ? () => startReply(entry) : undefined}
                {...commentActions(entry)}
              />
            )}
          />
        ))}
      </div>

      {barShown && <div aria-hidden data-testid="task-comments-clearance" style={{ height: barHeight }} />}
    </div>
  )
}
