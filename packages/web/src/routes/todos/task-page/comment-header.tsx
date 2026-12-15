import { SessionLink } from "@/components/chat/session-link"
import type { Employee, WorkItemCommentWire } from "@/lib/api"
import { formatRelativeTime } from "../util"
import { CommentAuthor, CommentAvatar, isMemberComment, useViewer } from "../attribution"
import { CommentSessionLink, DetachedBadge, useSessionDirectory } from "./session-ref"

/* A comment's header: who, in what role, and when. A root comment's is a band across its card. A
 * reply has no band, since one would read as the start of another item in the card. The operator's
 * accent tint is on the band of a root comment and on the role chip of a reply. */

const OPERATOR_TINT = "bg-[color-mix(in_oklab,var(--accent)_13%,var(--bg))] dark:bg-[color-mix(in_oklab,var(--accent)_22%,var(--bg))]"
const ROLE_CHIP = "inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-[var(--separator)] px-2 text-[11px] leading-[1.6] text-[var(--text-secondary)]"

function bandClass(operator: boolean): string {
  return `rounded-t-[15px] border-b border-[var(--separator)] py-2 ${operator ? OPERATOR_TINT : "bg-[var(--fill-tertiary)]"}`
}

export function CommentHeader({ comment, byName, reply }: { comment: WorkItemCommentWire; byName: Map<string, Employee>; reply: boolean }) {
  const operator = comment.authorKind === "operator"
  const edited = comment.editedAt && comment.deletedAt === null
  return (
    <header data-testid={`comment-header-${comment.id}`} data-operator={operator || undefined} className={`flex items-start gap-2 px-3.5 ${reply ? "pb-0.5 pt-1.5" : bandClass(operator)}`}>
      {/* Outside the wrapping group, so a role chip that wraps starts under the name, where a reply's text hangs. */}
      <span className="grid h-5 flex-none place-items-center"><CommentAvatar comment={comment} /></span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 truncate text-[12.5px] font-semibold text-[var(--text-primary)]"><CommentAuthor comment={comment} byName={byName} /></span>
        <RoleChip comment={comment} byName={byName} tinted={operator && reply} />
        {edited && <span className="text-[11px] text-[var(--text-secondary)]">(edited)</span>}
      </div>
      <span className="flex-none text-[11px] leading-[20px] tabular-nums text-[var(--text-secondary)]">{formatRelativeTime(comment.createdAt)}</span>
    </header>
  )
}

function useRoleName(comment: WorkItemCommentWire): string {
  const viewer = useViewer()
  if (comment.authorKind === "operator") return "Operator"
  if (isMemberComment(comment, viewer)) return "Member"
  return comment.authorKind === "employee" ? "Employee" : "System"
}

/** The role, and for a comment written from a session, the link that opens it. */
function RoleChip({ comment, byName, tinted }: { comment: WorkItemCommentWire; byName: Map<string, Employee>; tinted: boolean }) {
  const role = useRoleName(comment)
  return (
    <span className={`${ROLE_CHIP} ${tinted ? OPERATOR_TINT : "bg-[var(--bg)]"}`}>
      {role}
      {comment.sessionId && (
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
