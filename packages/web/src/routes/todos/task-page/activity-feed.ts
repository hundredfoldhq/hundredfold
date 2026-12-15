import type { WorkItemCommentWire, WorkItemEventWire, WorkItemRunWire } from "@/lib/api"
import { buildCommentThread, type CommentThreadNode } from "../comment-thread"

/* The pure models behind two tabs of Todo detail. Activity is the history:
 * audit events (field changes) and run attempts, oldest first, one line each and
 * nothing folded away, since that tab exists to be read in full. Comments is the
 * thread: newest first, so what was just said, or just arrived, is at the top by the
 * composer. The rendering lives in history.tsx and activity.tsx. */

const HTML_COMMENT_LINE = /^\s*<!--(?:(?!-->).)*-->\s*$/

/** Comment voices have their own tab; their audit shadows would double them in the history. */
const HISTORY_HIDDEN_KINDS = new Set(["comment_added", "comment_edited", "comment_deleted", "none"])

/* A run is one line, placed where it settled, or where it started while it is
 * still in flight: the history has no outcome to show for it and must not invent one. */
export type HistoryEntry =
  | { kind: "blocked-note"; at: string; event: WorkItemEventWire; note: string }
  | { kind: "event"; at: string; event: WorkItemEventWire }
  | { kind: "run"; at: string; run: WorkItemRunWire }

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

function blockedNoteEntries(events: WorkItemEventWire[]): HistoryEntry[] {
  return events.flatMap((event): HistoryEntry[] => {
    const note = blockedMoveNote(event)
    return note ? [{ kind: "blocked-note", at: event.createdAt, event, note }] : []
  })
}

export function buildHistory(events: WorkItemEventWire[], runs: WorkItemRunWire[]): HistoryEntry[] {
  // Ahead of the audit lines: at one instant the reason reads before the move that it explains.
  return [
    ...blockedNoteEntries(events),
    ...events
      .filter((event) => !HISTORY_HIDDEN_KINDS.has(event.kind) && !impliedByAssignment(event))
      .map((event): HistoryEntry => ({ kind: "event", at: event.createdAt, event })),
    ...runs.map((run): HistoryEntry => ({ kind: "run", at: run.endedAt ?? run.startedAt, run })),
  ].sort((a, b) => a.at.localeCompare(b.at))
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
