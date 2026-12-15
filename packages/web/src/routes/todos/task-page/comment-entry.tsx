import { useState } from "react"
import { CornerDownRight } from "@/components/ui/icon"
import type { Employee, WorkItemAttachmentWire, WorkItemCommentWire } from "@/lib/api"
import { CommentAuthor } from "../attribution"
import { CommentActions } from "./comment-actions"
import { AttachmentChips } from "./comment-attachments"
import { CommentBody } from "./comment-body"
import { useCommentDraft } from "./comment-draft"
import { CommentHeader } from "./comment-header"

/* One comment or reply inside a card: header, body, its files, then its actions, so a file is
 * never separated from the message that carried it. A reply's text hangs under its author's
 * name, clear of the avatar. */

export interface CommentEntryProps {
  comment: WorkItemCommentWire
  byName: Map<string, Employee>
  isDark: boolean
  attachments: WorkItemAttachmentWire[]
  workItemId: string
  reply?: boolean
  /** The comment this one answered when the gateway flattened the thread to its
   *  root; set only when that differs from the root and is loaded. */
  repliedTo?: WorkItemCommentWire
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

/** A reply is rounded, so its flash does not square off in the card, and its text hangs past the 18px avatar and 8px gap. */
const LAYOUT = {
  root: { entry: "", content: "", text: "pt-2.5" },
  reply: { entry: "rounded-[var(--radius-md)]", content: "pl-[26px]", text: "" },
}

function Actions({ comment, busy, onReply, onEdit, onDelete, edit }: CommentEntryProps & { edit: ReturnType<typeof useEdit> }) {
  if (comment.deletedAt !== null || edit.editing) return null
  return <CommentActions commentId={comment.id} busy={busy} onReply={onReply} onEditStart={onEdit ? edit.start : undefined} onDelete={onDelete} />
}

export function CommentEntry(props: CommentEntryProps) {
  const { comment, byName, attachments, workItemId, reply = false, repliedTo, flash = false } = props
  const edit = useEdit(workItemId, comment)
  // Held here, not in Text, so a long comment stays open across an edit.
  const [expanded, setExpanded] = useState(false)
  const layout = reply ? LAYOUT.reply : LAYOUT.root
  return (
    <section
      className={`min-w-0 pb-1.5 transition-colors duration-500 ${layout.entry} ${flash ? "bg-[var(--fill-tertiary)]" : ""}`}
      data-testid={`activity-comment-${comment.id}`}
      data-flash={flash ? "" : undefined}
    >
      <CommentHeader comment={comment} byName={byName} reply={reply} />
      <div className={layout.content}>
        <div className={`min-w-0 px-3.5 text-[14.5px] leading-[1.5] ${layout.text}`}>
          {repliedTo && <RepliedTo commentId={comment.id} repliedTo={repliedTo} byName={byName} />}
          {edit.editing ? <EditBox {...props} edit={edit} /> : <Text {...props} expanded={expanded} onToggle={() => setExpanded((open) => !open)} />}
        </div>
        <AttachmentChips attachments={attachments} workItemId={workItemId} />
        <Actions {...props} edit={edit} />
      </div>
    </section>
  )
}

function RepliedTo({ commentId, repliedTo, byName }: { commentId: string; repliedTo: WorkItemCommentWire; byName: Map<string, Employee> }) {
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
        className="w-full min-w-0 resize-y rounded-[10px] bg-[var(--fill-quaternary)] p-2.5 text-[14.5px] text-[var(--text-primary)] outline-none"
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
