import type { Employee, WorkItemEventWire } from "@/lib/api"

/** Compact relative time: "22m", "4h", "Yesterday", "Jul 4". Past only. */
export function formatRelativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ""
  const diff = Math.max(0, now - t)
  const min = Math.floor(diff / 60000)
  if (min < 1) return "just now"
  if (min < 60) return `${min}m`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h`
  const day = Math.floor(hr / 24)
  if (day === 1) return "Yesterday"
  if (day < 7) return `${day}d`
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

/** The forward-looking counterpart of `formatRelativeTime`, which clamps the
 *  future away by construction: how long a park has left, for a chip that ticks
 *  down. Empty once the moment has passed or when it will not parse, so the
 *  caller renders nothing rather than a countdown stuck at zero. */
export function formatCountdown(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t) || t <= now) return ""
  const min = Math.ceil((t - now) / 60000)
  if (min < 60) return `${min}m`
  const hr = Math.floor(min / 60)
  if (hr < 24) return min % 60 === 0 ? `${hr}h` : `${hr}h ${min % 60}m`
  return `${Math.floor(hr / 24)}d`
}

/** An escalation event's own reason, phrased for the thread and the card. A
 *  guard that escalates without one of these leaves the why-line blank. */
export function escalationReasonLabel(reason: unknown): string | null {
  // Retired with the round ceiling; older escalation events still carry it.
  if (reason === "max-rounds-exhausted") return "Review rounds exhausted"
  if (reason === "block_loop_detected") return "Blocked again for the same reason"
  return typeof reason === "string" && reason ? reason : null
}

/** A Todo's events without the closes that were undone and their undoing, as the gateway reads them to say what state the
 *  Todo is in and since when (`standingEvents` there). A skip the calendar took back is such a pair too. The activity
 *  feed shows both. */
export function standingEvents(events: readonly WorkItemEventWire[]): WorkItemEventWire[] {
  const undoneBy = (e: WorkItemEventWire) => (typeof e.detail?.undoneClose === "string" ? e.detail.undoneClose : undefined)
  const undone = new Set(events.map(undoneBy))
  return events.filter((e) => undoneBy(e) === undefined && !undone.has(e.id))
}

/** Why a Todo stopped in `status`: the note, or the escalation's reason, on
 *  the newest move into it, and that move. A boot migration out of a retired
 *  status (`escalated`) is read through to the move into that status, which is
 *  where the reason was given. */
export function stopReasonOf(trail: readonly WorkItemEventWire[], current: string): { note: string | null; event: WorkItemEventWire | null } {
  const events = standingEvents(trail)
  let status = current
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.toStatus !== status) continue
    if (e.detail?.reason === "retired-status" && e.fromStatus) {
      status = e.fromStatus
      continue
    }
    const note = moveReason(e)
    if (note || e.kind === "status_change") return { note, event: e }
  }
  return { note: null, event: null }
}

/** The reason an escalation gave for stopping a Todo in `current`, when that stop was an escalation
 *  and not a move: a guard names no note and writes no comment, so this is the only why there is. */
export function escalationStopLabel(events: readonly WorkItemEventWire[], current: string): string | null {
  const move = stopMoveOf(events, current)?.event
  return move?.kind === "escalated" ? escalationReasonLabel(move.detail?.reason) : null
}

/** The newest move into `current`, read through a boot migration out of a
 *  retired status: that move, and the status it really entered (`escalated`
 *  for a migrated escalation). */
export function stopMoveOf(trail: readonly WorkItemEventWire[], current: string): { event: WorkItemEventWire; entered: string } | null {
  const events = standingEvents(trail)
  let status = current
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.toStatus !== status) continue
    if (e.detail?.reason !== "retired-status" || !e.fromStatus) return { event: e, entered: status }
    status = e.fromStatus
  }
  return null
}

/** The reason one move states: its note, else an escalation's mapped reason. */
function moveReason(e: WorkItemEventWire): string | null {
  const note = typeof e.detail?.note === "string" ? e.detail.note.trim() : ""
  return note || (e.kind === "escalated" ? escalationReasonLabel(e.detail?.reason) : null)
}

/** The reserved assignee value for the operator; it is not on the roster. */
export const OPERATOR_ASSIGNEE = "@operator"

/** The `assignee` filter value that matches Todos with no assignee. */
export const UNASSIGNED_FILTER = "@unassigned"

/** Who is reading a Todo: the operator, or a board member (see `useViewer`). */
export type Viewer = "operator" | "member"

/** The generic actors a member's reads carry instead of internal ids, and the operator, as a member reads them. */
const MEMBER_ACTOR_WORDS: Record<string, string> = {
  [OPERATOR_ASSIGNEE]: "Operator",
  operator: "Operator",
  agent: "Agent",
  system: "System",
}

/** The word a member reads for a generic actor; null for anyone else, and for every actor in the operator's view. */
export function memberActorWord(actor: string | null | undefined, viewer: Viewer): string | null {
  return viewer === "member" && actor ? MEMBER_ACTOR_WORDS[actor] ?? null : null
}

/** Resolve a display name for an assignee employee key, falling back to the key. The operator reads themselves as
 *  "You"; a member reads the operator and the generic actors as words (`memberActorWord`). */
export function displayNameOf(assignee: string | null, byName: Map<string, Employee>, viewer: Viewer = "operator"): string {
  if (!assignee) return ""
  const word = memberActorWord(assignee, viewer)
  if (word) return word
  if (assignee === OPERATOR_ASSIGNEE) return "You"
  return byName.get(assignee)?.displayName ?? assignee
}

/** What the Agent filter reads when set: the employee's name, "No agent" for the none sentinel, "Operator" for a Todo whose
 *  agent slot is the operator (an old link's Assigned to me); null when unset. */
export function agentFilterLabel(agent: string | undefined, byName: Map<string, Employee>): string | null {
  if (!agent) return null
  if (agent === UNASSIGNED_FILTER) return "No agent"
  if (agent === OPERATOR_ASSIGNEE) return "Operator"
  return byName.get(agent)?.displayName ?? agent
}
