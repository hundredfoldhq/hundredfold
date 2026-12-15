import { useState } from "react"
import { CornerDownRight } from "@/components/ui/icon"
import type { Employee, WorkItemAttachmentWire, WorkItemCommentWire } from "@/lib/api"
import { CommentAuthor, CommentAvatar } from "../attribution"
import { CommentActions } from "./comment-actions"
import { AttachmentChips } from "./comment-attachments"
import { CommentAuthorName } from "./comment-author-name"
import { CommentBody } from "./comment-body"
import { useCommentDraft } from "./comment-draft"
import { BUBBLE_TINT, CommentHeader, OPERATOR_TINT } from "./comment-header"

/* One comment or reply as a speech bubble. The avatar hangs to its left, outside it. Inside, in
 * order: author name, role chip and time; the text; then that comment's own files, so a file is
 * never separated from the message that carried it. The actions sit directly under the bubble. The
 * operator's bubble is tinted (OPERATOR_TINT), everyone else's is --fill-tertiary. */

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

function Actions({ comment, busy, onReply, onEdit, onDelete, edit }: CommentEntryProps & { edit: ReturnType<typeof useEdit> }) {
  if (comment.deletedAt !== null || edit.editing) return null
  return <CommentActions commentId={comment.id} busy={busy} onReply={onReply} onEditStart={onEdit ? edit.start : undefined} onDelete={onDelete} />
}

export function CommentEntry(props: CommentEntryProps) {
  const { comment, byName, attachments, workItemId, repliedTo, showRepliedTo = false, flash = false } = props
  const edit = useEdit(workItemId, comment)
  // Held here, not in Text, so a long comment stays open across an edit.
  const [expanded, setExpanded] = useState(false)
  const operator = comment.authorKind === "operator"
  return (
    <section className="flex min-w-0 items-start gap-2" data-testid={`activity-comment-${comment.id}`} data-flash={flash ? "" : undefined}>
      {/* 18px wide plus the 8px gap is AVATAR_COLUMN (thread-geometry.ts). Level with the header's first line. */}
      <span className="mt-[11px] flex-none"><CommentAvatar comment={comment} /></span>
      <div className="min-w-0 flex-1">
        <div
          data-testid={`comment-bubble-${comment.id}`}
          className={`min-w-0 rounded-[14px] rounded-tl-[4px] px-3.5 pb-2.5 pt-2 transition-shadow duration-500 ${operator ? OPERATOR_TINT : BUBBLE_TINT} ${flash ? "shadow-[0_0_0_2px_var(--accent)]" : ""}`}
        >
          <CommentHeader comment={comment} byName={byName} />
          <div className="min-w-0 pt-1 text-[14.5px] leading-[1.5]">
            {repliedTo && <RepliedTo commentId={comment.id} repliedTo={repliedTo} byName={byName} shown={showRepliedTo} />}
            {edit.editing ? <EditBox {...props} edit={edit} /> : <Text {...props} expanded={expanded} onToggle={() => setExpanded((open) => !open)} />}
          </div>
          <AttachmentChips attachments={attachments} workItemId={workItemId} />
        </div>
        <Actions {...props} edit={edit} />
      </div>
    </section>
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
