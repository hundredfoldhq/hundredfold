import { useMemo, useState, type ReactNode } from "react"
import { CornerDownRight } from "@/components/ui/icon"
import { DecisionCard } from "@/components/decisions/decision-card"
import type { Employee, WorkItemAttachmentWire, WorkItemCommentWire } from "@/lib/api"
import { parseDecisionWire } from "@/lib/decision-wire"
import { CommentAuthor, CommentAvatar } from "../attribution"
import { CommentActions } from "./comment-actions"
import { AttachmentChips } from "./comment-attachments"
import { CommentAuthorName } from "./comment-author-name"
import { CommentBody } from "./comment-body"
import { useCommentDraft } from "./comment-draft"
import { BUBBLE_TINT, CommentHeader, OPERATOR_TINT } from "./comment-header"
import { AVATAR_GAP, AVATAR_SIZE, AVATAR_TOP } from "./thread-geometry"

/* One comment or reply as a speech bubble. The avatar hangs to its left, outside it. Inside, in
 * order: author name, role chip and time; the text; then that comment's own files, so a file is
 * never separated from the message that carried it. The actions sit directly under the bubble, and
 * a reply to it is written there. The operator's bubble is tinted (OPERATOR_TINT), everyone else's
 * is --fill-tertiary. A decision comment's body is the decision card, drawn flush in the bubble:
 * the bubble's header is the card's header, and it brings no frame of its own. */

export interface CommentEntryProps {
  comment: WorkItemCommentWire
  byName: Map<string, Employee>
  isDark: boolean
  attachments: WorkItemAttachmentWire[]
  workItemId: string
  /** The comment this one answers. Its position says so on screen; a screen reader is always told. */
  repliedTo?: WorkItemCommentWire
  /** Show whom it answers: from the point where the thread's step stopped growing, its position no longer says. */
  showRepliedTo?: boolean
  onReply?: () => void
  /** Operator-authored comments edit in place (gateway-enforced authority). */
  onEdit?: (body: string) => void
  /** The operator's surface deletes anything; tombstones keep shape. */
  onDelete?: () => void
  busy?: boolean
  /** The comment a file's "From a comment" link led to: lit briefly so the eye finds it. */
  flash?: boolean
  /** The box a reply to this comment is being written in, under its actions. */
  replyBox?: ReactNode
}

/** An edit in progress survives a switch to another tab and back (comment-draft.ts). */
function useEdit(workItemId: string, comment: WorkItemCommentWire) {
  const [editing, setEditing] = useCommentDraft(`${workItemId}:edit:${comment.id}`, false)
  const [draft, setDraft] = useCommentDraft(`${workItemId}:edit-text:${comment.id}`, "")
  return {
    editing,
    draft,
    setDraft,
    start: () => {
      setDraft(comment.body)
      setEditing(true)
    },
    stop: () => setEditing(false),
  }
}

/** Edit and Delete as the gateway will take them: it refuses to edit a decision comment, and to delete one while its decision is open. The controls are absent rather than offered and refused. */
function powersOf({ comment, onEdit, onDelete }: CommentEntryProps) {
  return {
    onEdit: comment.decision ? undefined : onEdit,
    onDelete: comment.decision?.state === "open" ? undefined : onDelete,
  }
}

function Actions(props: CommentEntryProps & { edit: ReturnType<typeof useEdit> }) {
  const { comment, busy, onReply, edit } = props
  if (comment.deletedAt !== null || edit.editing) return null
  const powers = powersOf(props)
  return <CommentActions commentId={comment.id} busy={busy} onReply={onReply} onEditStart={powers.onEdit ? edit.start : undefined} onDelete={powers.onDelete} />
}

export function CommentEntry(props: CommentEntryProps) {
  const { comment, byName, attachments, workItemId, flash = false, replyBox } = props
  const edit = useEdit(workItemId, comment)
  const operator = comment.authorKind === "operator"
  return (
    <section className="flex min-w-0 items-start" style={{ gap: AVATAR_GAP }} data-testid={`activity-comment-${comment.id}`} data-flash={flash ? "" : undefined}>
      <span className="flex-none" style={{ marginTop: AVATAR_TOP }}><CommentAvatar comment={comment} size={AVATAR_SIZE} /></span>
      <div className="min-w-0 flex-1">
        <div
          data-testid={`comment-bubble-${comment.id}`}
          className={`min-w-0 rounded-[14px] rounded-tl-[4px] px-3.5 pb-2.5 pt-2 transition-shadow duration-500 ${operator ? OPERATOR_TINT : BUBBLE_TINT} ${flash ? "shadow-[0_0_0_2px_var(--accent)]" : ""}`}
        >
          <CommentHeader comment={comment} byName={byName} />
          <EntryBody {...props} edit={edit} />
          <AttachmentChips attachments={attachments} workItemId={workItemId} />
        </div>
        <Actions {...props} edit={edit} />
        {replyBox}
      </div>
    </section>
  )
}

/** A decision comment's body is the decision card, drawn flush to the bubble's edges; any other, its text. A decision the card cannot read, or a deleted comment, is drawn as its text. */
function EntryBody(props: CommentEntryProps & { edit: ReturnType<typeof useEdit> }) {
  const { comment, byName, repliedTo, showRepliedTo = false, edit } = props
  // One parsed object per wire object, so the card tells a newer page from its own state.
  const decision = useMemo(() => parseDecisionWire(comment.decision), [comment.decision])
  // Held here, not in Text, so a long comment stays open across an edit.
  const [expanded, setExpanded] = useState(false)
  const replied = repliedTo && <RepliedTo commentId={comment.id} repliedTo={repliedTo} byName={byName} shown={showRepliedTo} />
  if (decision && comment.deletedAt === null) {
    return (
      <>
        {replied && <div className="pt-1 text-[14.5px]">{replied}</div>}
        {/* The card pads its own rows by the bubble's padding, so it takes that padding back here. */}
        <div data-testid={`activity-decision-${comment.id}`} className="-mx-3.5 min-w-0">
          <DecisionCard decision={decision} surface="todo" bare inset="gutter" />
        </div>
      </>
    )
  }
  return (
    <div className="min-w-0 pt-1 text-[14.5px] leading-[1.5]">
      {replied}
      {edit.editing ? <EditBox {...props} edit={edit} /> : <Text {...props} expanded={expanded} onToggle={() => setExpanded((open) => !open)} />}
    </div>
  )
}

function RepliedTo({ commentId, repliedTo, byName, shown }: { commentId: string; repliedTo: WorkItemCommentWire; byName: Map<string, Employee>; shown: boolean }) {
  if (!shown) return <span data-testid={`activity-replied-to-hidden-${commentId}`} className="sr-only">replying to <CommentAuthorName comment={repliedTo} byName={byName} /></span>
  return (
    <div data-testid={`activity-replied-to-${commentId}`} className="mb-1 flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)]">
      <CornerDownRight size={11} aria-hidden />
      <span>replying to <CommentAuthor comment={repliedTo} byName={byName} /></span>
    </div>
  )
}

function Text({ comment, byName, isDark, expanded, onToggle }: CommentEntryProps & { expanded: boolean; onToggle: () => void }) {
  if (comment.deletedAt !== null) return <span className="italic text-[var(--text-secondary)]">[deleted]</span>
  return (
    <CommentBody
      body={comment.body}
      byName={byName}
      isDark={isDark}
      expanded={expanded}
      onToggle={onToggle}
      previewTestId={`activity-preview-${comment.id}`}
    />
  )
}

function EditBox({ comment, onEdit, busy, edit }: CommentEntryProps & { edit: ReturnType<typeof useEdit> }) {
  const button = "focus-outline inline-flex items-center rounded outline-none hover:text-[var(--text-primary)] disabled:opacity-50 max-[700px]:min-h-[34px]"
  const save = () => {
    edit.stop()
    if (edit.draft.trim() && edit.draft !== comment.body) onEdit?.(edit.draft)
  }
  return (
    <div>
      <textarea
        autoFocus
        data-testid={`activity-edit-${comment.id}`}
        value={edit.draft}
        onChange={(e) => edit.setDraft(e.target.value)}
        rows={2}
        className="w-full min-w-0 resize-y rounded-[10px] bg-[var(--bg)] p-2.5 text-[14.5px] text-[var(--text-primary)] outline-none"
      />
      <div className="mt-1 flex gap-3.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
        <button type="button" data-testid={`activity-edit-save-${comment.id}`} disabled={busy || !edit.draft.trim()} onClick={save} className={button}>
          Save
        </button>
        <button type="button" onClick={edit.stop} className={button}>
          Cancel
        </button>
      </div>
    </div>
  )
}
