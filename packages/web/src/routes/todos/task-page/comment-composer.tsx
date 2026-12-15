import { useEffect, useMemo, useRef, type ClipboardEvent, type KeyboardEvent, type RefObject } from "react"
import { ArrowUp, FileText, Image as ImageIcon, Paperclip, X } from "@/components/ui/icon"
import { useCommentPicker } from "@/components/comment-picker"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import type { Employee, WorkItemCommentWire } from "@/lib/api"
import { operatorSafeTodoError } from "@/lib/todos"
import { CommentAuthor } from "../attribution"
import { useAddTodoComment } from "../use-todo-comment"
import { VisibleToCreatorHint, VisibleToMembersHint } from "../visibility-hint"
import { useCommentDraft } from "./comment-draft"

/* The box a comment or a reply is written in. The Comments tab has one for new comments (at the
 * head of the list on desktop, fixed at the bottom on a phone, where it takes replies too) and, on
 * desktop, one under the comment being replied to. Drafts and files are kept by what they are for, a
 * new comment or a reply to one comment, not by which box holds them: crossing the phone breakpoint
 * moves a reply to the other box with its text, and never turns a new comment into a reply. */

/** Files picked but not sent (local UI until send attaches them). */
interface PendingFile {
  key: string
  file: File
}

interface ComposerProps {
  workItemId: string
  byName: Map<string, Employee>
  announce: (message: string) => void
  visibleToMembers: boolean
  creatorReader: string | null
  /** The Todo is on a personal board, where nobody can be started on it. */
  personal: boolean
  /** The box under the comment it answers, on desktop. */
  inThread?: boolean
  phone?: boolean
  /** The comment it answers, or null for a new top-level comment. */
  replyTo: WorkItemCommentWire | null
  onCancelReply: () => void
  onSent: (answered: WorkItemCommentWire | null) => void
  /** A send failed and what it carried is back in the draft. */
  onRestored: (answered: WorkItemCommentWire | null) => void
  textareaRef: RefObject<HTMLTextAreaElement | null>
}

/** A composer's draft and files, kept per Todo outside the tab, and the send that clears them. */
function useComposer({ workItemId, replyTo, announce, onSent, onRestored }: ComposerProps) {
  const slot = replyTo ? `reply:${replyTo.id}` : "composer"
  const [draft, setDraft] = useCommentDraft(`${workItemId}:${slot}`, "")
  const [pending, setPending] = useCommentDraft<PendingFile[]>(`${workItemId}:${slot}:pending`, [])
  const send = useAddTodoComment(workItemId)
  const submit = () => {
    const body = draft.trim()
    if (!body || send.isPending) return
    // Cleared as it goes and put back if the send fails. The answer can land after this composer has
    // unmounted, where a per-call mutate callback never runs; the promise settles either way.
    setDraft("")
    setPending([])
    onSent(replyTo)
    void send.mutateAsync({ body, parentCommentId: replyTo?.id, files: pending.map((entry) => entry.file) }).catch((error: unknown) => {
      announce(operatorSafeTodoError(error, "Couldn't post the comment"))
      restore()
    })
  }
  /** A failed send's draft comes back, unless something new has been written since. */
  const restore = () => {
    let restored = false
    setDraft((current) => {
      if (current.trim()) return current
      restored = true
      return draft
    })
    if (!restored) return
    setPending((current) => [...pending, ...current])
    onRestored(replyTo)
  }
  const stage = (files: File[]) => {
    if (files.length === 0) return
    setPending((current) => [...current, ...files.map((file) => ({ key: `${file.name}-${file.size}-${crypto.randomUUID()}`, file }))])
  }
  const unstage = (key: string) => setPending((current) => current.filter((entry) => entry.key !== key))
  return { draft, setDraft, pending, stage, unstage, submit, sending: send.isPending }
}

/** The box is as tall as what is written in it, up to nine lines or so. */
function useGrowWith(draft: string, textareaRef: RefObject<HTMLTextAreaElement | null>) {
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = "auto"
    textarea.style.height = `${Math.min(textarea.scrollHeight, 144)}px`
    // A reply's box near the foot of the pane grows past it: keep its Send button in view while it is written in.
    if (document.activeElement === textarea) textarea.closest("[data-reply-box]")?.scrollIntoView?.({ block: "nearest" })
  }, [draft, textareaRef])
}

function sendOnEnter(event: KeyboardEvent, submit: () => void) {
  if (event.key !== "Enter" || event.shiftKey) return
  event.preventDefault()
  submit()
}

function stagePasted(event: ClipboardEvent, stage: (files: File[]) => void) {
  const files = [...event.clipboardData.files]
  if (files.length === 0) return
  event.preventDefault()
  stage(files)
}

export function CommentComposer(props: ComposerProps) {
  const { workItemId, byName, personal, inThread = false, phone = false, replyTo, onCancelReply, textareaRef } = props
  const testId = inThread ? "reply-composer" : "composer"
  const { draft, setDraft, pending, stage, unstage, submit, sending } = useComposer(props)
  const { memberMode } = useTodoCapabilities()
  // A member's comment wakes no one, and a mention starts nobody on a personal board, so there the picker offers no one to mention.
  const employees = useMemo(() => (memberMode || personal ? [] : [...byName.values()]), [byName, memberMode, personal])
  const picker = useCommentPicker({ value: draft, setValue: setDraft, employees, todoId: workItemId, sessionTags: !memberMode, textareaRef })
  useGrowWith(draft, textareaRef)

  return (
    <div className={`rounded-[22px] p-3 ${inThread ? "border border-[color-mix(in_oklab,var(--text-primary)_22%,var(--bg))] bg-[var(--bg)]" : "bg-[var(--bg-secondary)] shadow-[var(--shadow-card)]"}`}>
      {pending.length > 0 && <PendingFiles testId={`${testId}-pending`} pending={pending} onRemove={unstage} />}
      {replyTo && <ReplyingTo comment={replyTo} byName={byName} onCancel={onCancelReply} />}
      <div className="relative">
        {picker.list}
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={picker.onChange}
          onSelect={picker.onSelect}
          onKeyDown={(event) => {
            if (!picker.onKeyDown(event)) sendOnEnter(event, submit)
          }}
          onPaste={(event) => stagePasted(event, stage)}
          aria-label={replyTo ? "Reply" : "Add a comment"}
          data-testid={`${testId}-input`}
          rows={2}
          placeholder={placeholderOf(replyTo !== null, phone)}
          className="max-h-36 min-h-12 w-full resize-none overflow-y-auto bg-transparent px-1 text-[15px] leading-[1.5] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)]"
        />
      </div>
      <ReaderHints {...props} />
      <ComposerBar testId={testId} onFiles={stage} canSend={!sending && draft.trim() !== ""} onSend={submit} />
    </div>
  )
}

function placeholderOf(reply: boolean, phone: boolean): string {
  if (reply) return "Reply…"
  return phone ? "Comment" : "Comment…  ⇧↩ for a new line"
}

function ReplyingTo({ comment, byName, onCancel }: { comment: WorkItemCommentWire; byName: Map<string, Employee>; onCancel: () => void }) {
  return (
    <div className="mb-1 flex items-center gap-1.5 px-1 text-[12px] text-[var(--text-secondary)]">
      Replying to <CommentAuthor comment={comment} byName={byName} />
      <button type="button" onClick={onCancel} className="focus-outline rounded-full px-1.5 font-semibold text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)]">
        Cancel
      </button>
    </div>
  )
}

function ReaderHints({ visibleToMembers, creatorReader }: Pick<ComposerProps, "visibleToMembers" | "creatorReader">) {
  if (!visibleToMembers && !creatorReader) return null
  return (
    <div className="flex flex-col gap-0.5 px-1 pb-0.5">
      {visibleToMembers && <VisibleToMembersHint testId="composer-visibility-hint" />}
      {creatorReader && <VisibleToCreatorHint identity={creatorReader} testId="composer-creator-hint" />}
    </div>
  )
}

function PendingFiles({ testId, pending, onRemove }: { testId: string; pending: PendingFile[]; onRemove: (key: string) => void }) {
  return (
    <div className="mb-[9px] flex flex-wrap gap-2" data-testid={testId}>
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
            onClick={() => onRemove(entry.key)}
            className="absolute -right-1.5 -top-1.5 grid size-[18px] place-items-center rounded-full bg-[var(--bg-tertiary)] text-[var(--text-secondary)] shadow-[var(--shadow-subtle)]"
          >
            <X size={10} aria-hidden />
          </button>
        </span>
      ))}
    </div>
  )
}

function ComposerBar({ testId, onFiles, canSend, onSend }: { testId: string; onFiles: (files: File[]) => void; canSend: boolean; onSend: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null)
  return (
    <div className="mt-1 flex min-h-[34px] items-center gap-2">
      <button
        type="button"
        aria-label="Attach"
        data-testid={`${testId}-attach`}
        onClick={() => fileRef.current?.click()}
        className="focus-outline grid size-[34px] flex-none place-items-center rounded-[10px] text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-secondary)]"
      >
        <Paperclip size={15} aria-hidden />
      </button>
      <input
        ref={fileRef}
        type="file"
        multiple
        className="hidden"
        aria-hidden
        data-testid={`${testId}-file-input`}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ""
          onFiles(files)
        }}
      />
      <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-quaternary)] max-[700px]:hidden">
        ↩ to send · ⇧↩ new line · markdown
      </span>
      <button
        type="button"
        aria-label="Send"
        data-testid={`${testId}-send`}
        disabled={!canSend}
        onClick={onSend}
        className="focus-outline ml-auto grid size-[34px] flex-none place-items-center rounded-full outline-none disabled:opacity-40"
        style={{ background: "var(--accent-fill)", color: "var(--accent)", boxShadow: "var(--inset-shine)" }}
      >
        <ArrowUp size={15} aria-hidden />
      </button>
    </div>
  )
}
