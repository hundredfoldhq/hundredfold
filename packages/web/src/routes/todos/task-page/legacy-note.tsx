import type { Employee, WorkItemCommentWire, WorkItemEventWire } from "@/lib/api"
import { useState } from "react"
import { sessionIdFromActor } from "@/lib/session-tree-api"
import { CommentAuthor, CommentAvatar, isMemberIdentity, useViewer } from "../attribution"
import { formatRelativeTime } from "../util"
import { CommentSessionLink } from "./session-ref"
import { CommentBody } from "./comment-body"

/* A reason that older Todos stored on the move into Blocked, read back into the
 * feed as the entry it would be today: the author and time of the move, the
 * reason in the comment's own shape. Nothing was written to the comment table
 * for it, so it has no reply, edit or delete. */

/** The comment-shaped reading of an event's actor, so its author renders exactly as a comment's does. */
function authorOf(event: WorkItemEventWire, viewer: ReturnType<typeof useViewer>): Pick<WorkItemCommentWire, "authorKind" | "author" | "sessionId" | "authorLabel"> {
  const actor = event.actor
  if (actor === "operator") return { authorKind: "operator", author: "operator" }
  if (actor && isMemberIdentity(actor, viewer)) return { authorKind: "member", author: actor, ...(event.actorLabel ? { authorLabel: event.actorLabel } : {}) }
  const sessionId = sessionIdFromActor(actor)
  if (!actor || actor === "system" || sessionId) return { authorKind: "system", author: actor ?? "system", ...(sessionId ? { sessionId } : {}) }
  return { authorKind: "employee", author: actor }
}

export function LegacyBlockedNote({ event, note, byName, isDark }: { event: WorkItemEventWire; note: string; byName: Map<string, Employee>; isDark: boolean }) {
  const viewer = useViewer()
  const [expanded, setExpanded] = useState(false)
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
      <div className="ml-[26px] mt-[5px] text-[14.5px] leading-[1.5]">
        <CommentBody body={note} byName={byName} isDark={isDark} expanded={expanded} onToggle={() => setExpanded((open) => !open)} previewTestId={`activity-preview-${event.id}`} inlineRefs />
      </div>
    </div>
  )
}
