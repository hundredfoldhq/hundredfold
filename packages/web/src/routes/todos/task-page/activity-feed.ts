import type { WorkItemCommentWire, WorkItemEventWire, WorkItemRunOutcomeWire, WorkItemRunWire } from "@/lib/api"
import { buildCommentThread, type CommentThreadNode } from "../comment-thread"

/* The activity feed's pure model: audit events, comment threads and run
 * attempts merged into the one chronological stream the page reads bottom-up,
 * with quiet stretches of audit events folded away. The rendering that sits on
 * top of it lives in activity.tsx. */

const FOLD_THRESHOLD = 3
const HTML_COMMENT_LINE = /^\s*<!--(?:(?!-->).)*-->\s*$/

/** Comment voices render themselves; their audit shadows would double them. */
const FEED_HIDDEN_KINDS = new Set(["comment_added", "comment_edited", "comment_deleted", "none"])

/* A run enters the stream twice: once where it started and, once it has
 * reported an outcome, again where it settled. An attempt still in flight has
 * only the start — the stream has no outcome to show and must not invent one. */
type FeedEntry =
  | { kind: "comment"; at: string; node: CommentThreadNode }
  | { kind: "blocked-note"; at: string; event: WorkItemEventWire; note: string }
  | { kind: "event"; at: string; event: WorkItemEventWire }
  | { kind: "run-start"; at: string; run: WorkItemRunWire }
  | { kind: "run-end"; at: string; run: WorkItemRunWire; outcome: WorkItemRunOutcomeWire }

export type FeedBlock = FeedEntry | { kind: "fold"; events: WorkItemEventWire[] }

/** Where a thread sits in the stream. Threading is single-level, so a block
 *  carries several timestamps and gets one position — and it has to be the
 *  newest, or a reply written during an attempt sorts ahead of the attempt it
 *  answers and stops interleaving with it. */
function threadAt(node: CommentThreadNode): string {
  return node.replies.reduce((latest, reply) => (reply.createdAt > latest ? reply.createdAt : latest), node.comment.createdAt)
}

function runEntries(run: WorkItemRunWire): FeedEntry[] {
  const start: FeedEntry = { kind: "run-start", at: run.startedAt, run }
  if (run.endedAt === null || run.outcome === null) return [start]
  return [start, { kind: "run-end", at: run.endedAt, run, outcome: run.outcome }]
}

/** A `person_changed` the gateway marked `withAgent`: the write named only the agent slot (assigning or unassigning the operator),
 *  and that write's own line already says it, so one action leaves one line. A person set on its own keeps its line. */
function impliedByAssignment(event: WorkItemEventWire): boolean {
  return event.kind === "person_changed" && event.detail?.withAgent === true
}

/** A move between top level and sub-task level changes where the Todo sits in the tree, so it is a line of its own, not a quiet update. */
function isMove(event: WorkItemEventWire): boolean {
  return event.kind === "note" && (event.detail?.reparented != null || event.detail?.childReparented != null)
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

function blockedNoteEntries(events: WorkItemEventWire[]): FeedEntry[] {
  return events.flatMap((event): FeedEntry[] => {
    const note = blockedMoveNote(event)
    return note ? [{ kind: "blocked-note", at: event.createdAt, event, note }] : []
  })
}

export function buildFeed(
  events: WorkItemEventWire[],
  comments: WorkItemCommentWire[],
  runs: WorkItemRunWire[],
): FeedBlock[] {
  // Ahead of the audit lines: at one instant the reason reads before the move that it explains, as a comment then a status move does.
  const entries: FeedEntry[] = [
    ...blockedNoteEntries(events),
    ...events
      .filter((event) => !FEED_HIDDEN_KINDS.has(event.kind) && !impliedByAssignment(event))
      .map((event): FeedEntry => ({ kind: "event", at: event.createdAt, event })),
    ...buildCommentThread(comments).map((node): FeedEntry => ({ kind: "comment", at: threadAt(node), node })),
    ...runs.flatMap(runEntries),
  ].sort((a, b) => a.at.localeCompare(b.at))

  const blocks: FeedBlock[] = []
  let quiet: WorkItemEventWire[] = []
  const flushQuiet = () => {
    if (quiet.length >= FOLD_THRESHOLD) blocks.push({ kind: "fold", events: quiet })
    else for (const event of quiet) blocks.push({ kind: "event", at: event.createdAt, event })
    quiet = []
  }
  for (const entry of entries) {
    // Only an ordinary audit event is quiet enough to fold away. A comment, a
    // run boundary, a move in the tree, and the birth whisper each end the
    // stretch and stand alone.
    if (entry.kind === "event" && entry.event.kind !== "created" && !isMove(entry.event)) {
      quiet.push(entry.event)
      continue
    }
    flushQuiet()
    blocks.push(entry)
  }
  flushQuiet()
  return blocks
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
