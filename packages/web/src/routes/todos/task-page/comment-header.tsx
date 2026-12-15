import { SessionLink } from "@/components/chat/session-link"
import type { Employee, WorkItemCommentWire } from "@/lib/api"
import { formatRelativeTime } from "../util"
import { CommentAuthor, CommentAvatar, isMemberComment, useViewer } from "../attribution"
import { CommentSessionLink, DetachedBadge, useSessionDirectory } from "./session-ref"

/* A comment's header band: who, in what role, and when. An operator's band is tinted with the
 * accent, and that tint is the only thing that tells their comment apart. */

const OPERATOR_BAND = "bg-[color-mix(in_oklab,var(--accent)_13%,var(--bg))] dark:bg-[color-mix(in_oklab,var(--accent)_22%,var(--bg))]"
const ROLE_CHIP = "inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-[var(--separator)] bg-[var(--bg)] px-2 text-[11px] leading-[1.6] text-[var(--text-secondary)]"

/** A root comment heads its card, so its band is closed off; a reply's row has a band only when tinted. */
function bandClass(operator: boolean, reply: boolean): string {
  if (reply) return operator ? OPERATOR_BAND : ""
  return `rounded-t-[15px] border-b border-[var(--separator)] ${operator ? OPERATOR_BAND : "bg-[var(--fill-tertiary)]"}`
}

export function CommentHeader({ comment, byName, reply }: { comment: WorkItemCommentWire; byName: Map<string, Employee>; reply: boolean }) {
  const operator = comment.authorKind === "operator"
  const edited = comment.editedAt && comment.deletedAt === null
  return (
    <header data-testid={`comment-header-${comment.id}`} data-operator={operator || undefined} className={`flex items-start gap-2 px-3.5 py-2 ${bandClass(operator, reply)}`}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <CommentAvatar comment={comment} />
        <span className="min-w-0 truncate text-[12.5px] font-semibold text-[var(--text-primary)]"><CommentAuthor comment={comment} byName={byName} /></span>
        <RoleChip comment={comment} byName={byName} />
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
function RoleChip({ comment, byName }: { comment: WorkItemCommentWire; byName: Map<string, Employee> }) {
  const role = useRoleName(comment)
  return (
    <span className={ROLE_CHIP}>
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
