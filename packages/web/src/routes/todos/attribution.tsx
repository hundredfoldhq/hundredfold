import type { ReactNode } from "react"
import type { Employee, WorkItemCommentWire, WorkItemEventWire } from "@/lib/api"
import { GENERIC_MEMBER, memberIdOf } from "@/lib/accounts-api"
import { commentAuthorLabel } from "@/lib/todos"
import { useMember } from "@/hooks/use-principal"
import { EmployeeAvatar, OPERATOR_DEFAULT_EMOJI } from "@/components/ui/employee-avatar"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { FORMER_MEMBER, identityLabel, useResolvedIdentity } from "@/hooks/use-people-directory"
import { displayNameOf, type Viewer } from "./util"
import { activityActorWord } from "./task-page/activity-words"
import { SessionActor } from "./task-page/session-ref"
import { AppLabel, appIdOf } from "./task-page/app-name"

/* A board member shown where a Todo says who did something. Members are stamped `user:<id>` on
 * comments, events and `createdBy`; they render as a HumanAvatar and their display name, never as
 * the operator or a system actor. The directory is read only inside the member components below,
 * so a surface with no member on it (every surface of an instance without accounts) never asks. */

/** Who is reading. The operator reads their own hand as "You"; a board member reading the same comment, audit line or
 *  creator reads "Operator", and the generic `agent` / `system` actors their reads carry as "Agent" / "System". */
export function useViewer(): Viewer {
  return useMember() ? "member" : "operator"
}

/** A person: `user:<id>`, or, on a member's reads only, the generic `member` that stands for one no longer on their
 *  boards. For the operator `member` is an ordinary name (an employee may be called that). */
export function isMemberIdentity(identity: string | null | undefined, viewer: Viewer = "operator"): boolean {
  return memberIdOf(identity) !== null || (viewer === "member" && identity === GENERIC_MEMBER)
}

export function isMemberComment(comment: Pick<WorkItemCommentWire, "authorKind" | "author">, viewer: Viewer = "operator"): boolean {
  return comment.authorKind === "member" || isMemberIdentity(comment.author, viewer)
}

/** The person's badge. While the directory has not answered it is an empty badge of the same size:
 *  a guess would flash a wrong name, and the layout should not move when the answer lands. */
export function MemberAvatar({ identity, size = 18, round = false }: { identity: string; size?: number; round?: boolean }) {
  // The generic `member` names nobody: it is a former member outright, and the directory is never asked about it.
  if (identity === GENERIC_MEMBER) return <HumanAvatar name={FORMER_MEMBER} initials="?" size={size} round={round} />
  return <ResolvedMemberAvatar identity={identity} size={size} round={round} />
}

function ResolvedMemberAvatar({ identity, size, round }: { identity: string; size: number; round: boolean }) {
  const resolved = useResolvedIdentity(identity)
  if (resolved.kind === "pending") {
    return (
      <span
        aria-hidden
        data-testid="human-avatar-pending"
        className="inline-block shrink-0 bg-[var(--fill-secondary)]"
        style={{ width: size, height: size, borderRadius: round ? "50%" : Math.round(size * 0.3) }}
      />
    )
  }
  return resolved.kind === "member"
    ? <HumanAvatar name={resolved.displayName} initials={resolved.initials} size={size} round={round} />
    : <HumanAvatar name={identityLabel(resolved)} initials="?" size={size} round={round} />
}

export function MemberName({ identity }: { identity: string }) {
  return identity === GENERIC_MEMBER ? <>{FORMER_MEMBER}</> : <ResolvedMemberName identity={identity} />
}

function ResolvedMemberName({ identity }: { identity: string }) {
  return <>{identityLabel(useResolvedIdentity(identity))}</>
}

/** Avatar then name, the one-line form for a creator or a toucher. */
export function MemberChip({ identity, size = 14, className }: { identity: string; size?: number; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${className ?? ""}`}>
      <MemberAvatar identity={identity} size={size} />
      <span className="truncate"><MemberName identity={identity} /></span>
    </span>
  )
}

/* A board member's employee writes as its member (`user:<id>`) with the session kept beside it, and the gateway sends the words
 * that say so: "Pat (for Mia, a board member)", as `authorLabel` on a comment, `actorLabel` on an event and `createdByLabel` on a
 * Todo. Wherever the wire has them they are what is shown, whoever reads, the member included: this is the one place that decides
 * it. They are the member's own text, drawn as plain text only, and they wrap: a name is never cut off before "(for …". */

/** An employee's face on the Todo page: the same for every such employee, since the page is told the words and not which employee it is, and a face
 *  hashed from the words would differ from the one the member sees for that employee elsewhere. */
export const MEMBER_EMPLOYEE_EMOJI = "\u{1F916}"

/** The words for a board member's employee. */
export function EmployeeForMember({ label, className = "" }: { label: string; className?: string }) {
  return <span data-testid="employee-for-member" className={`min-w-0 whitespace-normal [overflow-wrap:anywhere] ${className}`}>{label}</span>
}

/** An employee's face and the words for it, as a person's chip is. The face is the employee's, never the member's photo or initials. */
export function EmployeeForMemberChip({ label, size = 14, className }: { label: string; size?: number; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 items-start gap-1.5 ${className ?? ""}`}>
      <EmployeeAvatar name={label} fallback={MEMBER_EMPLOYEE_EMOJI} size={size} fontSize={Math.round(size * 0.56)} className="mt-px bg-[var(--fill-secondary)]" />
      <EmployeeForMember label={label} />
    </span>
  )
}

/** Who a comment is shown as: the words for a member's employee where it has them, else who wrote it. */
export const shownAuthorOf = (comment: Pick<WorkItemCommentWire, "author" | "authorLabel">): string => comment.authorLabel ?? comment.author

/** Operator comments avatar as the reserved "operator" actor, not an employee. */
export function CommentAvatar({ comment, size = 18 }: { comment: WorkItemCommentWire; size?: number }) {
  const viewer = useViewer()
  if (comment.authorLabel) {
    return <EmployeeAvatar name={comment.authorLabel} fallback={MEMBER_EMPLOYEE_EMOJI} size={size} fontSize={Math.round(size * 0.56)} className="bg-[var(--fill-secondary)]" />
  }
  if (isMemberComment(comment, viewer)) return <MemberAvatar identity={comment.author} size={size} />
  const operator = comment.authorKind === "operator"
  return (
    <EmployeeAvatar
      name={operator ? "operator" : comment.author}
      fallback={operator ? OPERATOR_DEFAULT_EMOJI : undefined}
      size={size}
      fontSize={Math.round(size * 0.56)}
      className="bg-[var(--fill-secondary)]"
    />
  )
}

export function CommentAuthor({ comment, byName }: { comment: WorkItemCommentWire; byName: Map<string, Employee> }) {
  const viewer = useViewer()
  if (comment.authorLabel) return <EmployeeForMember label={comment.authorLabel} />
  if (comment.authorKind === "operator") return <>{viewer === "member" ? "Operator" : "You"}</>
  if (isMemberComment(comment, viewer)) return <MemberName identity={comment.author} />
  const app = appIdOf(comment.author)
  if (app) return <AppLabel appId={app} />
  const word = activityActorWord(comment.author, viewer)
  if (word) return <>{word}</>
  const label = comment.authorKind === "employee" ? displayNameOf(comment.author, byName) : commentAuthorLabel(comment.author, comment.authorKind)
  return <SessionActor actor={comment.author} byName={byName}>{label}</SessionActor>
}

/** The actor of an audit line. `children` is what a non-member actor reads as; `label` is the gateway's words for a member's employee. */
export function EventActor({ actor, label, byName, children }: { actor: string | null; label?: string; byName: Map<string, Employee>; children: ReactNode }) {
  const viewer = useViewer()
  if (label) return <EmployeeForMember label={label} />
  const app = appIdOf(actor)
  if (app) return <AppLabel appId={app} />
  if (!actor || !isMemberIdentity(actor, viewer)) return <SessionActor actor={actor} byName={byName}>{children}</SessionActor>
  return <MemberChip identity={actor} />
}

/** A Todo's birth event names its source (`connector`, `session`, `cron`…) as its actor for the operator, and its creator for a
 *  board member, so the event alone says neither which thing made the Todo nor, for a member, what kind. The Todo does: its
 *  `source`, `createdBy` and, to the operator, `sourceRef`. The event carries them, so the first line of the trail can say who
 *  made the Todo and from where (`task-page/activity-words.ts`) on either wire. The actor is left as it was recorded. */
export function withCreatorActor(
  events: WorkItemEventWire[],
  made: { createdBy?: string; source?: string; sourceRef?: string | null },
): WorkItemEventWire[] {
  const facts = {
    ...(made.createdBy ? { createdBy: made.createdBy } : {}),
    ...(made.source ? { source: made.source } : {}),
    ...(made.sourceRef ? { sourceRef: made.sourceRef } : {}),
  }
  if (Object.keys(facts).length === 0) return events
  return events.map((event) => (event.kind === "created" ? { ...event, detail: { ...facts, ...event.detail } } : event))
}

/** The newest audit line, when a member's hand (or their employee's) wrote it; null when the last hand was not a member's. */
function lastMemberEvent(events: WorkItemEventWire[], viewer: Viewer): WorkItemEventWire | null {
  const last = [...events].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  return last?.actor && isMemberIdentity(last.actor, viewer) ? last : null
}

/** The most recent member to write on a Todo, from its audit trail; null when the last hand was not a member's. */
export function lastMemberToucher(events: WorkItemEventWire[], viewer: Viewer = "operator"): string | null {
  return lastMemberEvent(events, viewer)?.actor ?? null
}

/** "last touched by <name>" on the Todo page, only when the newest audit line is a member's, or their employee's. */
export function LastTouchedBy({ events }: { events: WorkItemEventWire[] }) {
  const last = lastMemberEvent(events, useViewer())
  if (!last) return null
  return (
    <span data-testid="last-touched-by" className="text-[12px] font-normal text-[var(--text-quaternary)]">
      last touched by {last.actorLabel ? <EmployeeForMember label={last.actorLabel} /> : <MemberName identity={last.actor!} />}
    </span>
  )
}

/** Where an unassigned member-made Todo came from. It is stored as a connector's, so the source alone
 *  would read "Connector"; it reads as the person instead. */
export function MemberProvenance({ identity, label }: { identity: string; label?: string }) {
  const className = "text-[length:var(--text-caption1)] text-[var(--text-tertiary)]"
  return label ? <EmployeeForMemberChip label={label} className={className} /> : <MemberChip identity={identity} className={className} />
}
