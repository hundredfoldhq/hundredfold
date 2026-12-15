import type { LinkedSessionWire, WorkItemCommentWire, WorkItemEventWire, WorkItemRunWire } from "@/lib/api"
import { buildCommentThread, type CommentThreadNode } from "../comment-thread"

/* The pure models behind two tabs of Todo detail. Activity is one feed of field
 * changes, session links, comments and run attempts, oldest first: filtered by
 * the tab's segmented control, cut into days, with consecutive field changes and
 * consecutive comments folded into one group. Comments is the thread: newest
 * first, so what was just said, or just arrived, is at the top by the composer.
 * The rendering lives in history.tsx and activity.tsx. */

const HTML_COMMENT_LINE = /^\s*<!--(?:(?!-->).)*-->\s*$/

/** A comment's audit shadows would double the comment itself in the feed. */
const HISTORY_HIDDEN_KINDS = new Set(["comment_added", "comment_edited", "comment_deleted", "none"])

/** Events that put a session on the Todo: each reads as a link row, not a field change. */
const LINK_KINDS = new Set(["session_linked", "session_reattached"])

export type ActivityFilter = "all" | "history" | "runs" | "sessions"

/* A run sits where it settled, or where it started while it is still in flight:
 * there is no outcome to show for it and the feed must not invent one. */
export type ActivityItem =
  | { kind: "field"; id: string; at: string; event: WorkItemEventWire }
  | { kind: "blocked-note"; id: string; at: string; event: WorkItemEventWire; note: string }
  /** `current` marks the one row per session the Todo has linked now: what the Sessions filter lists. */
  | { kind: "link"; id: string; at: string; sessionId: string; event: WorkItemEventWire | null; current: boolean }
  | { kind: "comment"; id: string; at: string; comment: WorkItemCommentWire }
  | { kind: "run"; id: string; at: string; run: WorkItemRunWire }

/** A `person_changed` the gateway marked `withAgent`: the write named only the agent slot (assigning or unassigning the operator),
 *  and that write's own line already says it, so one action leaves one line. A person set on its own keeps its line. */
function impliedByAssignment(event: WorkItemEventWire): boolean {
  return event.kind === "person_changed" && event.detail?.withAgent === true
}

/** Moves that can carry a stop's reason: a status change, an escalation the gateway recorded (a detected block loop keeps the
 *  agent's own note), and a same-status note that annotated a stop. */
const STOP_KINDS = new Set(["status_change", "escalated", "note"])
/** Blocked, and the retired `escalated` status a boot migration later moved into Blocked: the note sits on the move into it. */
const STOP_STATUSES = new Set(["blocked", "escalated"])

/** The reason a move into Blocked stored on the move itself, from before the blocker was a comment: a legacy agent note or a
 *  stop reason the gateway wrote. A move that names its blocker comment has nothing extra to show: the comment is the reason,
 *  even where the move also carries a note (the gateway's `blockReason` may name the note; the thread has the comment). */
export function blockedMoveNote(event: WorkItemEventWire): string | null {
  if (!STOP_STATUSES.has(event.toStatus ?? "") || !STOP_KINDS.has(event.kind)) return null
  if (typeof event.detail?.blockerCommentId === "string" && event.detail.blockerCommentId) return null
  const note = typeof event.detail?.note === "string" ? event.detail.note.trim() : ""
  return note || null
}

function blockedNotes(events: WorkItemEventWire[]): ActivityItem[] {
  return events.flatMap((event): ActivityItem[] => {
    const note = blockedMoveNote(event)
    return note ? [{ kind: "blocked-note", id: `note-${event.id}`, at: event.createdAt, event, note }] : []
  })
}

function eventItem(event: WorkItemEventWire): ActivityItem {
  const sessionId = event.detail?.sessionId
  if (LINK_KINDS.has(event.kind) && typeof sessionId === "string" && sessionId) {
    return { kind: "link", id: event.id, at: event.createdAt, sessionId, event, current: false }
  }
  return { kind: "field", id: event.id, at: event.createdAt, event }
}

/** Marks the newest link row of each linked session, and adds a row for a linked session no event names. */
function withLinkedSessions(items: ActivityItem[], sessions: LinkedSessionWire[] | undefined, fallbackAt: string): ActivityItem[] {
  const linked = sessions && new Set(sessions.map((session) => session.id))
  const latest = new Map<string, ActivityItem>()
  for (const item of items) {
    if (item.kind !== "link") continue
    const seen = latest.get(item.sessionId)
    if (!seen || seen.at <= item.at) latest.set(item.sessionId, item)
  }
  const marked = items.map((item): ActivityItem =>
    item.kind === "link" && latest.get(item.sessionId) === item && (linked?.has(item.sessionId) ?? true) ? { ...item, current: true } : item)
  const unnamed = (sessions ?? []).filter((session) => !latest.has(session.id)).map((session): ActivityItem => {
    const at = [session.createdAt, session.lastActivity].find((value): value is string => typeof value === "string") ?? fallbackAt
    return { kind: "link", id: `session-${session.id}`, at, sessionId: session.id, event: null, current: true }
  })
  return [...marked, ...unnamed]
}

export function buildActivity({ events, runs, comments = [], sessions, fallbackAt = "" }: {
  events: WorkItemEventWire[]
  runs: WorkItemRunWire[]
  comments?: WorkItemCommentWire[]
  sessions?: LinkedSessionWire[]
  /** Where a linked session with no time of its own sits: the Todo's creation. */
  fallbackAt?: string
}): ActivityItem[] {
  const audit = events.filter((event) => !HISTORY_HIDDEN_KINDS.has(event.kind) && !impliedByAssignment(event)).map(eventItem)
  // Ahead of the audit lines: at one instant the reason reads before the move that it explains.
  return [
    ...blockedNotes(events),
    ...withLinkedSessions(audit, sessions, fallbackAt),
    ...comments.filter((comment) => !comment.deletedAt).map((comment): ActivityItem => ({ kind: "comment", id: comment.id, at: comment.createdAt, comment })),
    ...runs.map((run): ActivityItem => ({ kind: "run", id: run.id, at: run.endedAt ?? run.startedAt, run })),
  ].sort((a, b) => a.at.localeCompare(b.at))
}

const FILTERS: Record<ActivityFilter, (item: ActivityItem) => boolean> = {
  all: () => true,
  history: (item) => item.kind === "field" || item.kind === "blocked-note" || item.kind === "link",
  runs: (item) => item.kind === "run",
  sessions: (item) => item.kind === "link" && item.current,
}

export function filterActivity(items: ActivityItem[], filter: ActivityFilter): ActivityItem[] {
  return items.filter(FILTERS[filter])
}

export type GroupKind = "field" | "comment"

export type ActivityRow =
  | { kind: "item"; item: ActivityItem }
  | { kind: "group"; group: GroupKind; id: string; items: ActivityItem[] }

/** The events that change one of the Todo's fields. Anything else the gateway records (an escalation, a held
 *  dispatch, a recovery) keeps its own line, where its words can be read. */
const FIELD_CHANGE_KINDS = new Set([
  "created", "child_created", "status_change", "metadata_edited", "note", "person_changed", "label_changed",
  "sprint_changed", "attachment_added", "attachment_removed", "relation_added", "relation_removed",
])

function groupKindOf(item: ActivityItem): GroupKind | null {
  if (item.kind === "comment") return "comment"
  return item.kind === "field" && FIELD_CHANGE_KINDS.has(item.event.kind) ? "field" : null
}

/** Two or more field changes, or comments, in a row fold into one group; anything else between them ends it. */
export function groupRows(items: ActivityItem[]): ActivityRow[] {
  const runs: ActivityItem[][] = []
  for (const item of items) {
    const last = runs[runs.length - 1]
    const group = groupKindOf(item)
    if (group && last && groupKindOf(last[0]) === group) last.push(item)
    else runs.push([item])
  }
  return runs.map((run): ActivityRow => {
    const group = groupKindOf(run[0])
    return group && run.length > 1 ? { kind: "group", group, id: run[0].id, items: run } : { kind: "item", item: run[0] }
  })
}

/** "Today", "Yesterday", then the date in the reader's own time zone; a past year is named. */
export function dayLabel(at: string, now: Date): string {
  const date = new Date(at)
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  // Rounded, not divided exactly: a day the clocks change is 23 or 25 hours long.
  const back = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  if (back === 0) return "Today"
  if (back === 1) return "Yesterday"
  const year = date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const }
  return date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...year })
}

export interface ActivityDay {
  label: string
  rows: ActivityRow[]
}

/** The feed cut into days, each grouped on its own: a fold never spans two days. */
export function groupByDay(items: ActivityItem[], now: Date): ActivityDay[] {
  const days: Array<{ label: string; items: ActivityItem[] }> = []
  for (const item of items) {
    const label = dayLabel(item.at, now)
    const last = days[days.length - 1]
    if (last?.label === label) last.items.push(item)
    else days.push({ label, items: [item] })
  }
  return days.map((day) => ({ label: day.label, rows: groupRows(day.items) }))
}

/** Newest first; one instant (same millisecond) falls back to the id so the order is stable. */
function newestFirst(a: WorkItemCommentWire, b: WorkItemCommentWire): number {
  return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
}

/** The Comments tab's threads, newest first. A thread sits where its top-level comment was
 *  written, so a late reply does not lift an old thread to the top. Inside a thread the top-level
 *  comment stays at the head and the replies run newest first. A reply whose parent is not
 *  loaded stands as a top-level comment at its own time. */
export function commentThreads(comments: WorkItemCommentWire[]): CommentThreadNode[] {
  return buildCommentThread(comments)
    .map((node) => ({ ...node, replies: [...node.replies].sort(newestFirst) }))
    .sort((a, b) => newestFirst(a.comment, b.comment))
}

export function stripCommentMarkers(body: string): string {
  let inCodeBlock = false
  return body.split("\n").filter((line) => {
    if (line.startsWith("```")) {
      inCodeBlock = !inCodeBlock
      return true
    }
    return inCodeBlock || !HTML_COMMENT_LINE.test(line)
  }).join("\n")
}
