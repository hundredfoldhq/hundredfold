import { useEffect, useMemo, useRef } from "react"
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

/* The Comments tab: every thread, oldest first, and the composer below them. (The file keeps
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
  const fileRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  const invalidate = () => invalidateTodoComments(qc, id)

  const send = useAddTodoComment(id)
  const caps = useTodoCapabilities()
  const memberId = useMember()?.user.id ?? null
  // A member's comment wakes no one, so the picker offers no one to mention.
  const allEmployees = useMemo(() => (caps.memberMode ? [] : [...byName.values()]), [byName, caps.memberMode])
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
                reply={reply}
                repliedTo={repliedToOf(entry)}
                // The gateway flattens a reply to the thread root and records the comment answered.
                onReply={caps.comment ? () => setReplyTo(entry) : undefined}
                {...commentActions(entry)}
              />
            )}
          />
        ))}
      </div>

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

      {/* Desktop sticks to the inner scroll edge; mobile owns the viewport
          bottom above the safe area. */}
      {!caps.comment ? null : !mobile ? (
        <div
          className="sticky bottom-0 z-10 -mx-2 mt-6 px-2 pb-5 pt-5"
          data-testid="task-composer"
          style={{ background: "linear-gradient(to bottom, transparent, var(--bg) 18%)" }}
        >
          {composerCore}
        </div>
      ) : (
        mobileBar
      )}
    </div>
  )
}
