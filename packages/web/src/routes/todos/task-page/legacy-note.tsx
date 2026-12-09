import type { Employee, WorkItemCommentWire, WorkItemEventWire } from "@/lib/api"
import { AttachmentRefText } from "@/components/attachment-ref-preview"
import { sessionIdFromActor } from "@/lib/session-tree-api"
import { CommentAuthor, CommentAvatar, isMemberIdentity, useViewer } from "../attribution"
import { formatRelativeTime } from "../util"
import { CommentSessionLink } from "./session-ref"

/* A reason that older Todos stored on the move into Blocked, read back into the
 * thread as the entry it would be today: the author and time of the move, the
 * reason in the comment's own shape. Nothing was written to the comment table
 * for it, so it has no reply, edit or delete. */

/** The comment-shaped reading of an event's actor, so its author renders exactly as a comment's does. */
function authorOf(event: WorkItemEventWire, viewer: ReturnType<typeof useViewer>): Pick<WorkItemCommentWire, "authorKind" | "author" | "sessionId"> {
  const actor = event.actor
  if (actor === "operator") return { authorKind: "operator", author: "operator" }
  if (actor && isMemberIdentity(actor, viewer)) return { authorKind: "member", author: actor }
  const sessionId = sessionIdFromActor(actor)
  if (!actor || actor === "system" || sessionId) return { authorKind: "system", author: actor ?? "system", ...(sessionId ? { sessionId } : {}) }
  return { authorKind: "employee", author: actor }
}

export function LegacyBlockedNote({ event, note, byName }: { event: WorkItemEventWire; note: string; byName: Map<string, Employee> }) {
  const viewer = useViewer()
  const author = authorOf(event, viewer)
  const comment: WorkItemCommentWire = {
    id: event.id,
    workItemId: event.workItemId,
    parentCommentId: null,
    body: note,
    createdAt: event.createdAt,
    editedAt: null,
    deletedAt: null,
    ...author,
  }
  return (
    <div className="pb-0.5 pt-2" data-testid={`activity-blocked-note-${event.id}`}>
      <div className="flex items-center gap-2">
        <CommentAvatar comment={comment} />
        <span className="text-[12.5px] font-semibold text-[var(--text-secondary)]"><CommentAuthor comment={comment} byName={byName} /></span>
        <span className="text-[10.5px] text-[var(--text-quaternary)]">{formatRelativeTime(event.createdAt)}</span>
        <CommentSessionLink sessionId={comment.sessionId} byName={byName} />
      </div>
      <div className="relative ml-[26px] mt-[5px] whitespace-pre-wrap break-words pl-3 text-[14.5px] leading-[1.5] text-[var(--text-primary)]">
        <span aria-hidden className="absolute bottom-[3px] left-0 top-[3px] w-[2px] rounded-[1px] bg-[var(--fill-primary)]" />
        <AttachmentRefText text={note} />
      </div>
    </div>
  )
}
