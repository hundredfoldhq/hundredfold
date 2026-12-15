import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUp, FileText, Image as ImageIcon, Paperclip, X } from "@/components/ui/icon"
import {
  api,
  type Employee,
  type WorkItemAttachmentWire,
  type WorkItemCommentWire,
  type WorkItemDetailWire,
} from "@/lib/api"
import { operatorSafeTodoError } from "@/lib/todos"
import { useCommentPicker } from "@/components/comment-picker"
import { invalidateTodoComments, useAddTodoComment } from "../use-todo-comment"
import { commentHeadRequest, mergeCommentPages } from "./comment-window"
import { CommentAuthor } from "../attribution"
import { CommentCard } from "./comment-card"
import { CommentEntry } from "./comment-entry"
import { COMMENT_COLLAPSE_THRESHOLD } from "./comment-body"
import { onComposerFocusRequest, takeComposerFocus } from "./composer-focus"
import { commentThreads } from "./activity-feed"
import { useCommentDraft } from "./comment-draft"
import { commentPowers } from "@/lib/todo-capabilities"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import { VisibleToCreatorHint, VisibleToMembersHint } from "../visibility-hint"
import { useMember } from "@/hooks/use-principal"

/* The Comments tab: the composer on desktop, then every thread, newest first; replies
 * inside a thread run newest first under their top-level comment. (The file keeps
 * its old name from when comments and history shared one feed; the history is
 * history.tsx.) Each thread is one card (comment-card.tsx). The same multiline
 * composer docks at the thread edge on desktop and mobile. */

export { COMMENT_COLLAPSE_THRESHOLD }

/** Pending composer files (local UI until send attaches them). */
interface PendingFile {
  key: string
  file: File
}

export function CommentsSection({
  detail,
  byName,
  mobile,
  barHidden = false,
  isDark = true,
  announce,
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
  announce: (message: string) => void
  /** The board has members: what is written here is read by them. */
  visibleToMembers?: boolean
  /** An open Todo a board member created: they read what is written here, wherever the Todo now sits. */
  creatorReader?: string | null
  /** A comment to bring into view on arrival (the Files tab's link to the comment that carries a file). */
  focusCommentId?: string | null
  /** Called once the comment was brought into view, or turned out not to be in the thread. */
  onCommentFocused?: () => void
}) {
  const qc = useQueryClient()
  const id = detail.workItem.id
  const head = commentHeadRequest(detail.comments)
  // Unseeded: skipToken means a short thread never refetches, so a seed would freeze at first paint and outlive a delete.
  const commentsQuery = useQuery({
    queryKey: ["work-item-comments", id],
    queryFn: head ? () => api.listWorkItemComments(id, head) : skipToken,
    staleTime: 10_000,
  })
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

  const comments = useMemo(() => mergeCommentPages(commentsQuery.data, detail.comments), [commentsQuery.data, detail.comments])
  const commentsById = useMemo(() => new Map(comments.map((c) => [c.id, c])), [comments])
  const repliedToOf = (comment: WorkItemCommentWire) =>
    comment.repliedToId && comment.repliedToId !== comment.parentCommentId
      ? commentsById.get(comment.repliedToId)
      : undefined
  const threads = useMemo(() => commentThreads(comments), [comments])


  // Kept per Todo outside this tab, so a half-written comment survives a switch to another tab.
  const [draft, setDraft] = useCommentDraft(`${id}:composer`, "")
  const [replyTo, setReplyTo] = useCommentDraft<WorkItemCommentWire | null>(`${id}:reply-to`, null)
  const [pending, setPending] = useCommentDraft<PendingFile[]>(`${id}:pending`, [])
  // Which threads have their replies open, kept like the draft so a tab switch does not fold them.
  const [openThreads, setOpenThreads] = useCommentDraft<string[]>(`${id}:open-threads`, [])
  const openThread = (rootId: string) => setOpenThreads((open) => (open.includes(rootId) ? open : [...open, rootId]))
  const toggleThread = (rootId: string) =>
    setOpenThreads((open) => (open.includes(rootId) ? open.filter((other) => other !== rootId) : [...open, rootId]))

  // Brings the linked comment into view once it is rendered: the older part of a long thread loads after first paint, so a miss waits for it.
  const [flashId, setFlashId] = useState<string | null>(null)
  const commentsSettled = !head || commentsQuery.isFetched
  useEffect(() => {
    if (!focusCommentId) return
    if (!commentsById.has(focusCommentId)) {
      if (commentsSettled) onCommentFocused?.()
      return
    }
    // A reply sits in its thread's folded list: open the thread first, and come back once it renders.
    const target = commentsById.get(focusCommentId)!
    const rootId = target.parentCommentId
    if (rootId && !openThreads.includes(rootId)) {
      openThread(rootId)
      return
    }
    const element = document.querySelector(`[data-testid="activity-comment-${focusCommentId}"]`)
    element?.scrollIntoView?.({ block: "center" })
    setFlashId(focusCommentId)
    onCommentFocused?.()
  }, [focusCommentId, commentsById, commentsSettled, onCommentFocused, openThreads])
  useEffect(() => {
    if (!flashId) return
    const timer = window.setTimeout(() => setFlashId(null), 1800)
    return () => window.clearTimeout(timer)
  }, [flashId])
  const fileRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  const invalidate = () => invalidateTodoComments(qc, id)

  const send = useAddTodoComment(id)
  const caps = useTodoCapabilities()
  const memberId = useMember()?.user.id ?? null
  // A member's comment wakes no one, so the picker offers no one to mention.
  // A mention starts whoever it names on the Todo, which nobody is on a personal board.
  const personal = detail.workItem.personalBoard === true
  const allEmployees = useMemo(() => (caps.memberMode || personal ? [] : [...byName.values()]), [byName, caps.memberMode, personal])
  const picker = useCommentPicker({ value: draft, setValue: setDraft, employees: allEmployees, todoId: id, sessionTags: !caps.memberMode, textareaRef: composerRef })

  // Comment edit/delete carried over from the retired sheet (stage-B review
  // disposition b): edit only what the operator authored, delete anything —
  // the gateway enforces the same authority server-side.
  const editComment = useMutation({
    mutationFn: ({ commentId, body }: { commentId: string; body: string }) =>
      api.editWorkItemComment(id, commentId, body),
    onError: (error) => announce(operatorSafeTodoError(error, "Couldn't save the comment")),
    onSettled: invalidate,
  })
  const removeComment = useMutation({
    mutationFn: (commentId: string) => api.deleteWorkItemComment(id, commentId),
    onError: (error) => announce(operatorSafeTodoError(error, "Couldn't delete the comment")),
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

  // The desktop composer heads the list, so a reply to a comment further down brings it into view.
  const startReply = (target: WorkItemCommentWire) => {
    setReplyTo(target)
    if (!mobile) requestAnimationFrame(() => composerRef.current?.focus())
  }

  const submit = () => {
    const body = draft.trim()
    if (!body || send.isPending) return
    // Cleared as it goes and put back if the send fails. The answer can land after this tab has
    // unmounted, where a per-call mutate callback never runs; the promise settles either way.
    const sent = { draft, replyTo, pending }
    setDraft("")
    setReplyTo(null)
    setPending([])
    // A reply lands inside its thread's fold: open it, so the writer sees what was sent.
    if (sent.replyTo) openThread(sent.replyTo.parentCommentId ?? sent.replyTo.id)
    void send.mutateAsync({ body, parentCommentId: sent.replyTo?.id, files: sent.pending.map((p) => p.file) }).catch((error: unknown) => {
      announce(operatorSafeTodoError(error, "Couldn't post the comment"))
      restoreDraft(sent)
    })
  }
  /** A failed send's draft comes back, unless something new has been written since. */
  const restoreDraft = (sent: { draft: string; replyTo: WorkItemCommentWire | null; pending: PendingFile[] }) => {
    let restored = false
    setDraft((current) => {
      if (current.trim()) return current
      restored = true
      return sent.draft
    })
    if (!restored) return
    setReplyTo(sent.replyTo)
    setPending((current) => [...sent.pending, ...current])
  }
  // A move into Blocked asks for the composer, whether this thread mounts after the ask or was
  // already on screen; the textarea is absent for a reader who cannot comment, so the ask waits.
  useEffect(() => {
    const take = () => { if (composerRef.current && takeComposerFocus(id)) composerRef.current.focus() }
    take()
    return onComposerFocusRequest((requested) => { if (requested === id) take() })
  }, [id, caps.comment])
  useEffect(() => {
    const textarea = composerRef.current
    if (!textarea) return
    textarea.style.height = "auto"
    textarea.style.height = `${Math.min(textarea.scrollHeight, 144)}px`
  }, [draft])
  const stageFiles = (files: File[]) => {
    setPending((current) => [
      ...current,
      ...files.map((file) => ({ key: `${file.name}-${file.size}-${crypto.randomUUID()}`, file })),
    ])
  }

  const pendingChips = pending.length > 0 && (
    <div className="flex flex-wrap gap-2" data-testid="composer-pending">
      {pending.map((entry) => (
        <span
          key={entry.key}
          className="relative flex h-10 items-center gap-2 rounded-[10px] bg-[var(--fill-secondary)] pl-2 pr-3 text-[12.5px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-ambient)]"
        >
          <span className="grid size-6 place-items-center rounded-[7px] bg-[var(--fill-tertiary)] text-[var(--text-tertiary)]">
            {entry.file.type.startsWith("image/") ? <ImageIcon size={12} aria-hidden /> : <FileText size={12} aria-hidden />}
          </span>
          <span className="max-w-40 truncate">{entry.file.name}</span>
          <button
            type="button"
            aria-label={`Remove ${entry.file.name}`}
            onClick={() => setPending((current) => current.filter((candidate) => candidate.key !== entry.key))}
            className="absolute -right-1.5 -top-1.5 grid size-[18px] place-items-center rounded-full bg-[var(--bg-tertiary)] text-[var(--text-secondary)] shadow-[var(--shadow-subtle)]"
          >
            <X size={10} aria-hidden />
          </button>
        </span>
      ))}
    </div>
  )

  const replyRow = replyTo && (
    <div className="mb-1 flex items-center gap-1.5 text-[12px] text-[var(--text-tertiary)]">
      Replying to <CommentAuthor comment={replyTo} byName={byName} />
      <button
        type="button"
        onClick={() => setReplyTo(null)}
        className="focus-outline rounded-full px-1.5 font-semibold text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)]"
      >
        Cancel
      </button>
    </div>
  )

  const inputProps = {
    value: draft,
    onChange: picker.onChange,
    onSelect: picker.onSelect,
    onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (picker.onKeyDown(e)) return
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault()
        submit()
      }
    },
    onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const files = [...e.clipboardData.files]
      if (files.length > 0) {
        e.preventDefault()
        stageFiles(files)
      }
    },
    "aria-label": replyTo ? "Reply" : "Add a comment",
    "data-testid": "composer-input",
  }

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

  const composerCore = (
    <div className="rounded-[22px] bg-[var(--bg-secondary)] p-3 shadow-[var(--shadow-card)]">
      {pendingChips && <div className="mb-[9px]">{pendingChips}</div>}
      {replyRow}
      <div className="relative">
        {picker.list}
        <textarea
          {...inputProps}
          ref={composerRef}
          rows={2}
          placeholder={replyTo ? "Reply…" : mobile ? "Comment" : "Comment…  ⇧↩ for a new line"}
          className="max-h-36 min-h-12 w-full resize-none overflow-y-auto bg-transparent px-1 text-[15px] leading-[1.5] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)]"
        />
      </div>
      {(visibleToMembers || creatorReader) && (
        <div className="flex flex-col gap-0.5 px-1 pb-0.5">
          {visibleToMembers && <VisibleToMembersHint testId="composer-visibility-hint" />}
          {creatorReader && <VisibleToCreatorHint identity={creatorReader} testId="composer-creator-hint" />}
        </div>
      )}
      <div className="mt-1 flex min-h-[34px] items-center gap-2">
        <button
          type="button"
          aria-label="Attach"
          data-testid="composer-attach"
          onClick={() => fileRef.current?.click()}
          className="focus-outline grid size-[34px] flex-none place-items-center rounded-[10px] text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-secondary)]"
        >
          <Paperclip size={15} aria-hidden />
        </button>
        <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-quaternary)] max-[700px]:hidden">
          ↩ to send · ⇧↩ new line · markdown
        </span>
        <button
          type="button"
          aria-label="Send"
          data-testid="composer-send"
          disabled={send.isPending || !draft.trim()}
          onClick={submit}
          className="focus-outline grid size-[34px] flex-none place-items-center rounded-full outline-none disabled:opacity-40"
          style={{ background: "var(--accent-fill)", color: "var(--accent)", boxShadow: "var(--inset-shine)" }}
        >
          <ArrowUp size={15} aria-hidden />
        </button>
      </div>
    </div>
  )

  /* The mobile composer uses the same card anatomy as desktop, fixed above
   * the safe area while the task-page takeover hides the tab bar. */
  const mobileBar = (
    <div
      ref={barRef}
      data-testid="task-composer-mobile"
      hidden={barHidden}
      className="fixed inset-x-0 bottom-0 z-20 px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2.5"
      style={{
        background: "linear-gradient(to bottom, transparent, var(--bg) 18%)",
      }}
    >
      {composerCore}
    </div>
  )

  return (
    <div data-testid="task-comments" className="pt-2">
      {/* Desktop: the composer heads the list, so a new comment lands right under it. Mobile owns
          the viewport bottom above the safe area. */}
      {!caps.comment ? null : !mobile ? (
        <div className="pb-3 pt-1" data-testid="task-composer">
          {composerCore}
        </div>
      ) : (
        mobileBar
      )}

      {threads.length === 0 && <p className="py-2 text-[13px] text-[var(--text-tertiary)]">No comments yet.</p>}
      <div className="flex flex-col gap-3.5">
        {threads.map((node) => (
          <CommentCard
            key={node.comment.id}
            node={node}
            byName={byName}
            open={openThreads.includes(node.comment.id)}
            onToggle={() => toggleThread(node.comment.id)}
            renderEntry={(entry, reply) => (
              <CommentEntry
                key={entry.id}
                comment={entry}
                byName={byName}
                isDark={isDark}
                attachments={attachmentsByComment.get(entry.id) ?? []}
                workItemId={id}
                flash={flashId === entry.id}
                reply={reply}
                repliedTo={repliedToOf(entry)}
                // The gateway flattens a reply to the thread root and records the comment answered.
                onReply={caps.comment ? () => startReply(entry) : undefined}
                {...commentActions(entry)}
              />
            )}
          />
        ))}
      </div>

      {barShown && <div aria-hidden data-testid="task-comments-clearance" style={{ height: barHeight }} />}

      <input
        ref={fileRef}
        type="file"
        multiple
        className="hidden"
        aria-hidden
        data-testid="composer-file-input"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ""
          if (files.length > 0) stageFiles(files)
        }}
      />
    </div>
  )
}
