// The Todos display model (GRS-021d). Pure, framework-free view logic over the
// work-item wire types: the status→group mapping, the "Needs you" derivation,
// the attention derivation, filters, and the small provenance helpers.
// The gateway owns the truth (status is derived server-side, spawn ≠ done); this
// module only *arranges* what it returns — it never invents a status.

import type {
  ReviewAddresseeWire,
  WorkItemCompactWire,
  WorkItemStatusWire,
  WorkItemSourceWire,
} from "./api"
import { ApiError } from "./api"
import { isParked } from "./parked"
export { isPositiveTodoVersion } from "./api"

/** Human label for a raw status (sheet, people queue, sub-lines). */
export const STATUS_LABEL: Record<WorkItemStatusWire, string> = {
  backlog: "To do",
  executing: "In progress",
  in_review: "In review",
  done: "Done",
  blocked: "Blocked",
  cancelled: "Cancelled",
}

/** The glyph/colour key for a status circle. Distinct from the display group:
 *  a blocked card sits in Executing but keeps its blocked glyph + colour. */
export type StateKey =
  | "backlog"
  | "executing"
  | "review"
  | "done"
  | "blocked"
  | "cancelled"
export function stateKeyOf(status: WorkItemStatusWire): StateKey {
  return status === "in_review" ? "review" : status
}

// ── Terminal / open sets ────────────────────────────────────────────────────
const TERMINAL: ReadonlySet<WorkItemStatusWire> = new Set<WorkItemStatusWire>(["done", "cancelled"])
export function isOpen(status: WorkItemStatusWire): boolean {
  return !TERMINAL.has(status)
}

const SAFE_TODO_ERROR_BY_CODE: Readonly<Record<string, string>> = {
  WORK_ITEM_ESCALATED: "This Todo is escalated. Use the human operator surface for this transition.",
  WORK_ITEM_VERSION_CONFLICT: "This Todo changed elsewhere. Reload it before saving again.",
  TODO_VERSION_CONFLICT: "This Todo changed elsewhere. Reload it before saving again.",
  TODO_IDEMPOTENCY_CONFLICT: "This edit request conflicts with an earlier request. Reload remote to discard all local edits before starting a new edit.",
  TODO_PRECONDITION_REQUIRED: "This Todo requires a current version before it can be saved. Reload it and try again.",
  TODO_INVALID_VERSION: "This Todo version is invalid. Reload it and try again.",
  TODO_INVALID_PATCH: "This Todo edit is invalid. Review the changed fields and try again.",
  WORK_ITEM_NOT_FOUND: "This Todo no longer exists.",
  DECISION_OPEN: "This comment holds an open decision. Answer or withdraw the decision first.",
  DECISION_COMMENT: "A decision comment can't be edited. Its text comes from the decision.",
  PROJECT_ARCHIVED: "That project is archived and takes no new Todos.",
  PROJECT_UNKNOWN: "That project is not available. Pick another one.",
  PROJECT_ON_SUBTASK: "A sub-Todo is in its top-level Todo's project. Set it there.",
  TODO_ALREADY_EXECUTING: "Someone is already working this Todo. Message their session instead of dispatching it again.",
}

function normalizedTodoErrorCode(error: ApiError): string | undefined {
  return error.code?.trim().toUpperCase()
}

export function isTodoVersionConflictError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return normalizedTodoErrorCode(error) === "TODO_VERSION_CONFLICT"
    || normalizedTodoErrorCode(error) === "WORK_ITEM_VERSION_CONFLICT"
}

export function isTodoIdempotencyConflictError(error: unknown): boolean {
  return error instanceof ApiError
    && normalizedTodoErrorCode(error) === "TODO_IDEMPOTENCY_CONFLICT"
}

/** Closed safe-copy mapping. Raw backend diagnostics stay on ApiError for
 * protected diagnostics, never in visible or accessible operator output. */
export function operatorSafeTodoError(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback
  const code = normalizedTodoErrorCode(error)
  if (code && SAFE_TODO_ERROR_BY_CODE[code]) return SAFE_TODO_ERROR_BY_CODE[code]
  if (isTodoVersionConflictError(error)) return SAFE_TODO_ERROR_BY_CODE.WORK_ITEM_VERSION_CONFLICT
  if (error.status === 404) return SAFE_TODO_ERROR_BY_CODE.WORK_ITEM_NOT_FOUND
  if (error.status === 403 && /\b(?:escalated|sticky terminal)\b/i.test(error.message)) {
    return "This transition needs explicit operator authority. Use the human operator surface if it is intentional."
  }
  return fallback
}

// ── Manual rank ordering (design-todos §4.5 / §7.3) ─────────────────────────
// Default sort IS manual: rank ascending when present, then updatedAt desc for
// never-ranked items. Ranked items always lead unranked ones.
export function compareRank(a: WorkItemCompactWire, b: WorkItemCompactWire): number {
  const ar = a.rank ?? null
  const br = b.rank ?? null
  if (ar != null && br != null && ar !== br) return ar - br
  if (ar != null && br == null) return -1
  if (ar == null && br != null) return 1
  return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)
}

/** A column's order: the Todos the operator pinned (kept) lead, each group in manual rank order.
 *  Rank alone never decides across the boundary — a pinned Todo with a low-priority rank still sits above
 *  every unpinned one — so a rank is only ever compared with the rank of a card in the same group. */
export function compareBoardOrder(a: WorkItemCompactWire, b: WorkItemCompactWire): number {
  const ak = a.kept === true
  const bk = b.kept === true
  if (ak !== bk) return ak ? -1 : 1
  return compareRank(a, b)
}

/** Where a dragged card may land among `siblings` (the column in board order, the dragged card left out):
 *  a pinned card stays inside the pinned group, an unpinned one at or after its end. A drop on the wrong side
 *  of the boundary lands on the boundary itself — after the last pinned card. */
export function clampDropIndex(siblings: readonly WorkItemCompactWire[], kept: boolean, index: number): number {
  const pinned = siblings.filter((it) => it.kept === true).length
  const clamped = Math.min(Math.max(index, 0), siblings.length)
  return kept ? Math.min(clamped, pinned) : Math.max(clamped, pinned)
}

/** The ranks of the cards either side of a drop at `index`, read inside the dropped card's own group so the
 *  midpoint is never taken across the pinned/unpinned boundary (where the ranks need not be in order). */
export function dropRankNeighbours(
  siblings: readonly WorkItemCompactWire[],
  kept: boolean,
  index: number,
): { before: number | null; after: number | null } {
  const at = clampDropIndex(siblings, kept, index)
  const pinned = siblings.filter((it) => it.kept === true).length
  const group = kept ? siblings.slice(0, pinned) : siblings.slice(pinned)
  const i = at - (kept ? 0 : pinned)
  return { before: group[i - 1]?.rank ?? null, after: group[i]?.rank ?? null }
}

/** The rank value that lands an item between its new neighbours (midpoint;
 *  open-ended steps of 1024 at either edge). Neighbours without a rank fall
 *  back to their list position so a drop into an unranked list still resolves. */
export function rankBetween(before: number | null | undefined, after: number | null | undefined): number {
  if (before != null && after != null) return (before + after) / 2
  if (before != null) return before + 1024
  if (after != null) return after - 1024
  return 0
}

const DAY_MS = 24 * 60 * 60 * 1000

// ── Needs-you inbox ─────────────────────────────────────────────────────────
// The gateway owns attention routing (?needsAttentionFor=me); this keeps the rows that still visibly need it, since an older
// gateway over-returns and a park runs out between refetches. An unexpired park leaves the set outright, gate included.
export type NeedsYouSet = WorkItemCompactWire[]

/** The employee a Todo in review waits on, when its review is addressed to one
 *  (a child of an employee-owned Todo) rather than to the operator's desk. */
export function reviewAddresseeEmployee(item: { status: WorkItemStatusWire; reviewAddressee?: ReviewAddresseeWire }): string | null {
  return item.status === "in_review" && item.reviewAddressee?.kind === "employee" ? item.reviewAddressee.employee : null
}

export function needsAttention(item: WorkItemCompactWire, now = Date.now()): boolean {
  // A deadline at risk is about time running out, whatever the Todo itself is waiting on.
  if (item.attentionLane === "deadline") return true
  // What it waited for was cancelled, and only a person's choice moves it on, whatever its status.
  if (item.attentionLane === "held") return true
  // An employee-addressed review waits on that employee; the parent surfaces if they never act.
  if (reviewAddresseeEmployee(item)) return false
  // Waiting on other work is not waiting on a person: it leaves the set when the work is done, like an unexpired park.
  if (item.waitingOn && item.waitingOn.length > 0) return false
  return item.attentionLane === "recovering" || item.attentionLane === "manager" || (!isParked(item.parkedUntil, now) && item.status === "blocked")
}

export function deriveNeedsYou(items: WorkItemCompactWire[], now = Date.now()): NeedsYouSet {
  return items.filter((item) => needsAttention(item, now))
}

// ── Provenance whisper ──────────────────────────────────────────────────────
const PROVENANCE_WORD: Record<WorkItemSourceWire, string> = {
  human: "You",
  delegation: "Delegation",
  cron: "Cron",
  workflow: "Workflow",
  session: "Session",
  connector: "Connector",
  goal: "Goal",
}

/** The "· <name>" suffix parsed from a machine-minted sourceRef, when present.
 *  `cron:<jobId>:<iso>` → jobId; `workflow:<defId>:<runId>` → defId. */
export function provenanceSuffix(source: WorkItemSourceWire, sourceRef?: string | null): string | null {
  const safeRef = publicWorkItemReference(sourceRef)
  if (!safeRef) return null
  if (source === "cron") {
    const m = /^cron:([^:]+):/.exec(safeRef)
    return m ? m[1] : null
  }
  if (source === "workflow") {
    const m = /^workflow:([^:]+):/.exec(safeRef)
    return m ? m[1] : null
  }
  return null
}

export function provenanceLabel(source: WorkItemSourceWire, sourceRef?: string | null): string {
  const base = PROVENANCE_WORD[source]
  const suffix = provenanceSuffix(source, sourceRef)
  return suffix ? `${base} · ${suffix}` : base
}

// ── Priority ────────────────────────────────────────────────────────────────
/** Priority int (0–3) → label. Higher int = higher priority; 2 is the default. */
export function priorityLabel(priority: number): string {
  return priority >= 3 ? "High" : priority === 2 ? "Medium" : priority === 1 ? "Low" : "None"
}

/** Transport-only work-item ids must never cross into user-facing metadata. */
export function publicWorkItemReference(value: string | null | undefined): string | null {
  const reference = value?.trim() ?? ""
  if (!reference || /(?:^|[^a-z0-9])wi_[a-z0-9_-]+/i.test(reference)) return null
  return reference
}

// ── History grouping (closed-status filters regroup by date, §3) ────────────
export type DateBucket = "today" | "yesterday" | "week" | "earlier"
export const DATE_BUCKETS: readonly DateBucket[] = ["today", "yesterday", "week", "earlier"]
export const DATE_BUCKET_LABEL: Record<DateBucket, string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "This week",
  earlier: "Earlier",
}

export function dateBucketOf(iso: string, now: number): DateBucket {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return "earlier"
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  if (t >= startOfToday.getTime()) return "today"
  if (t >= startOfToday.getTime() - DAY_MS) return "yesterday"
  if (t >= startOfToday.getTime() - 6 * DAY_MS) return "week"
  return "earlier"
}

export interface HistoryGroup {
  bucket: DateBucket
  label: string
  items: WorkItemCompactWire[]
}

/** Newest-first date grouping for history views. Empty buckets don't render. */
export function groupHistory(items: WorkItemCompactWire[], now: number): HistoryGroup[] {
  const buckets = new Map<DateBucket, WorkItemCompactWire[]>()
  for (const b of DATE_BUCKETS) buckets.set(b, [])
  for (const it of items) buckets.get(dateBucketOf(it.updatedAt, now))!.push(it)
  return DATE_BUCKETS.map((b) => {
    const list = buckets.get(b)!.slice()
    list.sort((a, x) => (Date.parse(x.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))
    return { bucket: b, label: DATE_BUCKET_LABEL[b], items: list }
  }).filter((g) => g.items.length > 0)
}

/** Human label for a comment author. Employee identities resolve through the
 *  caller's display-name map at the component layer; this covers the fixed
 *  kinds and passes raw identities (slug or `session:<uuid>`) through. */
export function commentAuthorLabel(author: string, authorKind: string): string {
  if (authorKind === "operator") return "Operator"
  if (authorKind === "system") return "System"
  if (authorKind === "member") return "Board member"
  return author
}
