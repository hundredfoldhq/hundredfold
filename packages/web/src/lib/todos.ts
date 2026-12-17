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
import { isOverdue, todoDateOf, wallClockIn, type DatedTodo } from "./todo-dates"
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

// ── Filters (design-todos §4.3) ─────────────────────────────────────────────
// The chips choose WHAT; the grouping adapts. Filters map 1:1 to server query
// params and persist in the URL. `status: "open"` is the default lens (the 6
// open statuses + the recent-done window); a closed status regroups by date.

export type StatusFilter = "open" | "all" | WorkItemStatusWire
export type DateFilter = "today" | "week" | "month"
/** Due-WINDOW filter (slice 6, board filter row). Deliberately client-side
 *  over the loaded columns — the wire has no due param and must not grow one
 *  (stage-A review F1 disposition). */
export type DueFilter = "overdue" | "today" | "week" | "month"

export interface TodoFilters {
  status: StatusFilter
  /** The agent slot: an employee name, or `@unassigned` for Todos with no agent. */
  agent?: string
  /** The person slot: `@operator`, `user:<id>`, or `@unassigned` for Todos with no person. Independent of `agent`;
   *  both set means both must match. */
  person?: string
  department?: string
  source?: WorkItemSourceWire
  date?: DateFilter
  /** Label name (or id) — the gateway's `label` list param accepts either. */
  label?: string
  /** Sprints to show: each an id, `active` (the running sprint) or `none` (in no sprint). A Todo shows when it is in
   *  any of them. Absent or empty is no sprint filter. */
  sprints?: string[]
  /** Hide Todos whose start date is still ahead. The gateway reads it at each request, so a Todo comes back once its
   *  start has passed. Absent is no filter. */
  startable?: boolean
  due?: DueFilter
  q?: string
}


/** Where the single Assignee filter's value lands now. It always matched the agent slot (`assignee`, including the operator
 *  and the none sentinel), so it lands on Agent: an old link or saved view keeps its exact Todos. Person = Me is a different
 *  question (the person slot) and is not what an old "Assigned to me" asked. */
export function legacyAssigneeFilter(assignee: string | null | undefined): Pick<TodoFilters, "person" | "agent"> {
  return assignee ? { agent: assignee } : {}
}

/** Transport-only work-item ids must never cross into user-facing metadata. */
export function publicWorkItemReference(value: string | null | undefined): string | null {
  const reference = value?.trim() ?? ""
  if (!reference || /(?:^|[^a-z0-9])wi_[a-z0-9_-]+/i.test(reference)) return null
  return reference
}

/** How many filter chips are set away from their default. Search is separate. */
export function activeFilterCount(f: TodoFilters): number {
  let n = 0
  if (f.status !== "open") n++
  if (f.agent) n++
  if (f.person) n++
  if (f.department) n++
  if (f.source) n++
  if (f.date) n++
  if (f.label) n++
  if (f.sprints?.length) n++
  if (f.startable) n++
  if (f.due) n++
  return n
}

/** since/until ISO bounds for a date filter. `until` pins the window's upper
 *  edge explicitly so date-filtered queries (list AND search) are bounded on
 *  both sides server-side. */
export function dateBounds(date: DateFilter | undefined, now: number): { since?: string; until?: string } {
  if (!date) return {}
  const d = new Date(now)
  if (date === "today") {
    d.setHours(0, 0, 0, 0)
  } else if (date === "week") {
    d.setHours(0, 0, 0, 0)
    d.setDate(d.getDate() - 6)
  } else {
    d.setHours(0, 0, 0, 0)
    d.setMonth(d.getMonth() - 1)
  }
  return { since: d.toISOString(), until: new Date(now).toISOString() }
}

// NOTE: there is deliberately NO client-side re-filter of server results for
// dimensions the gateway owns. The gateway owns `q` (escaped-LIKE over
// title+body), `since`/`until`, `label` and `sprint` and `startable` — a title-only client pass would
// silently discard body-only matches (shipped bug, QA 2026-07-10). The ONE
// sanctioned client-side dimension is the due WINDOW below: the wire has no
// due param and must not grow one (stage-A review F1 disposition), so it
// filters the loaded columns.

/** The end of a due window, as the day after its last: tomorrow, a week on, or a month on. */
function dueWindowEnd(today: string, due: "today" | "week" | "month"): string {
  const end = new Date(`${today}T00:00:00.000Z`)
  if (due === "month") end.setUTCMonth(end.getUTCMonth() + 1)
  else end.setUTCDate(end.getUTCDate() + (due === "today" ? 1 : 7))
  return end.toISOString().slice(0, 10)
}

/** Client-side due-window predicate. Windows run forward from today in the user's zone (a due date is a promise
 *  about the future); Overdue is strictly the past. An item without a due date never matches a due filter. */
export function matchesDueFilter(item: DatedTodo, due: DueFilter | undefined, now: number, zone: string): boolean {
  if (!due) return true
  if (!item.dueAt) return false
  if (due === "overdue") return isOverdue(item.dueAt, item.dueDateOnly === true, zone, now)
  const value = todoDateOf(item, "dueAt", zone)
  if (!value) return false
  const today = wallClockIn(now, zone).day
  return value.day >= today && value.day < dueWindowEnd(today, due)
}

/** URL ⇄ filter mapping, so a filtered view is shareable and survives refresh. */
export function filtersToSearchParams(f: TodoFilters): URLSearchParams {
  const p = new URLSearchParams()
  if (f.status !== "open") p.set("status", f.status)
  if (f.person) p.set("person", f.person)
  if (f.agent) p.set("agent", f.agent)
  if (f.department) p.set("department", f.department)
  if (f.source) p.set("source", f.source)
  if (f.date) p.set("date", f.date)
  if (f.label) p.set("label", f.label)
  for (const sprint of f.sprints ?? []) p.append("sprint", sprint)
  if (f.startable) p.set("startable", "true")
  if (f.due) p.set("due", f.due)
  const safeQuery = publicWorkItemReference(f.q)
  if (safeQuery) p.set("q", safeQuery)
  return p
}

const STATUS_FILTER_VALUES: ReadonlySet<string> = new Set([
  "all", "backlog", "executing", "blocked", "in_review", "done", "cancelled",
])
const SOURCE_VALUES: ReadonlySet<string> = new Set(["human", "delegation", "cron", "workflow", "session", "connector", "goal"])
const DATE_VALUES: ReadonlySet<string> = new Set(["today", "week", "month"])
const DUE_VALUES: ReadonlySet<string> = new Set(["overdue", "today", "week", "month"])

/** The gateway refuses a longer list, or an entry past this length, so a hand-built link cannot make every board request fail. */
export const MAX_SPRINT_FILTERS = 20
export const MAX_SPRINT_FILTER_LENGTH = 200

export function filtersFromSearchParams(p: URLSearchParams): TodoFilters {
  const f: TodoFilters = { status: "open" }
  const status = p.get("status")
  if (status && STATUS_FILTER_VALUES.has(status)) f.status = status as StatusFilter
  // The single Assignee filter this replaced: links and stored views written before the split still open the same
  // Todos. New params win when a URL carries both.
  const legacy = legacyAssigneeFilter(p.get("assignee")?.trim())
  const person = p.get("person")?.trim() || legacy.person
  if (person) f.person = person
  const agent = p.get("agent")?.trim() || legacy.agent
  if (agent) f.agent = agent
  const department = p.get("department")?.trim()
  if (department) f.department = department
  const source = p.get("source")
  if (source && SOURCE_VALUES.has(source)) f.source = source as WorkItemSourceWire
  const date = p.get("date")
  if (date && DATE_VALUES.has(date)) f.date = date as DateFilter
  const label = p.get("label")?.trim()
  if (label) f.label = label
  // One `sprint` param per entry; a link written when the filter held a single sprint reads as a list of one.
  // `active` and `none` are the gateway's words in any case; the menu ticks them by their lower-case form.
  const sprints = [...new Set(
    p.getAll("sprint")
      .map((sprint) => sprint.trim())
      .filter((sprint) => sprint && sprint.length <= MAX_SPRINT_FILTER_LENGTH)
      .map((sprint) => (/^(active|none)$/i.test(sprint) ? sprint.toLowerCase() : sprint)),
  )].slice(0, MAX_SPRINT_FILTERS)
  if (sprints.length > 0) f.sprints = sprints
  if (p.get("startable") === "true") f.startable = true
  const due = p.get("due")
  if (due && DUE_VALUES.has(due)) f.due = due as DueFilter
  const q = publicWorkItemReference(p.get("q"))
  if (q) f.q = q
  return f
}

// ── Filter persistence ──────────────────────────────────────────────────────
// The filters live in the URL, so a filtered view is shareable and a refresh
// keeps it. That is not enough across a board switch or a new tab, where the
// URL arrives empty and the operator's view resets. So the set is mirrored to
// localStorage — which the URL cannot reach across a tab — and reconciled on
// the board's mount: the URL wins whenever it names a filter, the stored set is
// the fallback when it does not.

export const BOARD_FILTERS_STORAGE_KEY = "hundredfold-board-filters"

/** The dimensions the board filters on — the params a filtered URL carries.
 *  Key-based on purpose: `?status=open` is an explicit request for the default
 *  and must not read as an empty, unfiltered URL. */
const FILTER_PARAM_KEYS = ["status", "person", "agent", "assignee", "department", "source", "date", "label", "sprint", "startable", "due", "q"] as const

export function hasFilterParams(p: URLSearchParams): boolean {
  return FILTER_PARAM_KEYS.some((key) => p.has(key))
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">

function safeLocalStorage(): StorageLike | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage
  } catch {
    return undefined
  }
}

/** The stored filter set, or null when nothing meaningful is stored (or the
 *  stored value is unreadable). Parsed back through the same URL vocabulary, so
 *  a stale or hand-edited value can never smuggle an unknown shape into the
 *  data layer. */
export function readPersistedFilters(storage: StorageLike | undefined = safeLocalStorage()): TodoFilters | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(BOARD_FILTERS_STORAGE_KEY)
    if (!raw) return null
    const filters = filtersFromSearchParams(new URLSearchParams(raw))
    return activeFilterCount(filters) > 0 || filters.q ? filters : null
  } catch {
    return null
  }
}

/** Mirror the set to storage. A default set clears the key rather than storing
 *  an empty value, so "nothing set" is unambiguous. Best-effort: private mode
 *  and quota errors must never break the board. */
export function writePersistedFilters(f: TodoFilters, storage: StorageLike | undefined = safeLocalStorage()): void {
  if (!storage) return
  try {
    const serialized = filtersToSearchParams(f).toString()
    if (serialized) storage.setItem(BOARD_FILTERS_STORAGE_KEY, serialized)
    else storage.removeItem(BOARD_FILTERS_STORAGE_KEY)
  } catch {
    /* persistence is a convenience, never a hard dependency */
  }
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
