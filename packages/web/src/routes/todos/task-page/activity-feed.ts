import type { WorkItemCommentWire, WorkItemEventWire, WorkItemRunWire } from "@/lib/api"
import { buildCommentThread, type CommentThreadNode } from "../comment-thread"

/* The pure models behind two tabs of Todo detail. Activity is the history:
 * audit events (field changes) and run attempts, oldest first, one line each and
 * nothing folded away, since that tab exists to be read in full. Comments is the
 * thread: each root comment with its replies, oldest thread first, so the newest
 * sits by the composer below it. The rendering
 * lives in history.tsx and activity.tsx. */

const HTML_COMMENT_LINE = /^\s*<!--(?:(?!-->).)*-->\s*$/

/** Comment voices have their own tab; their audit shadows would double them in the history. */
const HISTORY_HIDDEN_KINDS = new Set(["comment_added", "comment_edited", "comment_deleted", "none"])

/* A run is one line, placed where it settled, or where it started while it is
 * still in flight: the history has no outcome to show for it and must not invent one. */
export type HistoryEntry =
  | { kind: "blocked-note"; at: string; event: WorkItemEventWire; note: string }
  | { kind: "event"; at: string; event: WorkItemEventWire }
  | { kind: "run"; at: string; run: WorkItemRunWire }

/** Where a thread sorts. Threading is single-level, so a thread carries several
 *  timestamps and gets one position: its newest, so a thread with a fresh reply
 *  moves down beside the composer. */
function threadAt(node: CommentThreadNode): string {
  return node.replies.reduce((latest, reply) => (reply.createdAt > latest ? reply.createdAt : latest), node.comment.createdAt)
}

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

/** The Comments tab's threads, oldest first. */
export function commentThreads(comments: WorkItemCommentWire[]): CommentThreadNode[] {
  return buildCommentThread(comments)
    .map((node) => ({ node, at: threadAt(node) }))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(({ node }) => node)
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
