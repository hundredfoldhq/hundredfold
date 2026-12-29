import { SessionLink } from "@/components/chat/session-link"
import type { Employee, WorkItemCommentWire } from "@/lib/api"
import { formatRelativeTime } from "../util"
import { CommentAuthor, isMemberComment, MemberName, useViewer } from "../attribution"
import { CommentSessionLink, DetachedBadge, useSessionDirectory } from "./session-ref"
import { appIdOf } from "./app-name"

/* A comment's header, the first line inside its bubble: who, in what role, and when. The avatar
 * is not here: it hangs to the left of the bubble (comment-entry.tsx). */

/** The operator's bubble. Everyone else's is --fill-tertiary (BUBBLE_TINT). */
export const OPERATOR_TINT = "bg-[color-mix(in_oklab,var(--accent)_13%,var(--bg))] dark:bg-[color-mix(in_oklab,var(--accent)_22%,var(--bg))]"
export const BUBBLE_TINT = "bg-[var(--fill-tertiary)]"
const ROLE_CHIP = "inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-[var(--separator)] bg-[var(--bg)] px-2 text-[11px] leading-[1.6] text-[var(--text-secondary)]"

export function CommentHeader({ comment, byName }: { comment: WorkItemCommentWire; byName: Map<string, Employee> }) {
  const operator = comment.authorKind === "operator"
  const edited = comment.editedAt && comment.deletedAt === null
  return (
    <header data-testid={`comment-header-${comment.id}`} data-operator={operator || undefined} className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`min-w-0 ${comment.authorLabel ? "" : "truncate "}text-[12.5px] font-semibold text-[var(--text-primary)]`}><CommentAuthor comment={comment} byName={byName} /></span>
        <RoleChip comment={comment} byName={byName} />
        {edited && <EditedMark comment={comment} />}
      </div>
      <span className="flex-none text-[11px] leading-[20px] tabular-nums text-[var(--text-secondary)]">{formatRelativeTime(comment.createdAt)}</span>
    </header>
  )
}

/** "(edited)", or "(edited by <name>)" when somebody other than the writer edited it (an employee's comment its member or an owner edited). */
function EditedMark({ comment }: { comment: WorkItemCommentWire }) {
  const viewer = useViewer()
  const by = comment.editedBy
  return (
    <span data-testid={`comment-edited-${comment.id}`} className="text-[11px] text-[var(--text-secondary)]">
      {by ? <>(edited by {by === "operator" ? (viewer === "member" ? "Operator" : "You") : <MemberName identity={by} />})</> : "(edited)"}
    </span>
  )
}

function useRoleName(comment: WorkItemCommentWire): string {
  const viewer = useViewer()
  if (comment.authorKind === "operator") return "Operator"
  // A member's employee is an employee, whatever the row it writes under is stored as.
  if (comment.authorLabel) return "Agent"
  if (isMemberComment(comment, viewer)) return "Member"
  if (appIdOf(comment.author)) return "App"
  return comment.authorKind === "employee" ? "Agent" : "System"
}

/** The role, and for a comment written from a session, the link that opens it. */
function RoleChip({ comment, byName }: { comment: WorkItemCommentWire; byName: Map<string, Employee> }) {
  const role = useRoleName(comment)
  return (
    <span className={ROLE_CHIP}>
      {role}
      {comment.sessionId && !comment.authorLabel && (
        <>
          <span aria-hidden>·</span>
          <WritingSession sessionId={comment.sessionId} byName={byName} />
        </>
      )}
    </span>
  )
}

function WritingSession({ sessionId, byName }: { sessionId: string; byName: Map<string, Employee> }) {
  const entry = useSessionDirectory()?.[sessionId]
  if (entry?.missing) return <CommentSessionLink sessionId={sessionId} byName={byName} />
  return (
    <>
      <SessionLink sessionId={sessionId} fallbackLabel={entry?.title?.trim() || "session"} className="max-w-[16rem] font-semibold text-[var(--text-primary)]" />
      <DetachedBadge sessionId={sessionId} />
    </>
  )
}
