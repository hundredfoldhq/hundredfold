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
import {
  FILTER_FIELD_PARAMS,
  FILTER_FIELDS,
  readDateValue,
  readFieldFilters,
  writeFieldFilters,
  type FieldFilter,
  type FieldFilters,
  type FilterField,
} from "./todo-filter-params"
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
// The chips choose WHAT; the grouping adapts. Filters map to server query
// params and persist in the URL and the stored copy. `status: "open"` is the
// default lens (the 6 open statuses + the recent-done window); a closed status
// regroups by date.

export type StatusFilter = "open" | "all" | WorkItemStatusWire
export type DateFilter = "today" | "week" | "month"

export interface TodoFilters {
  status: StatusFilter
  /** The list fields, each any-of (`is`) or none-of (`not`) its values. Person holds `@operator`, `user:<id>` or `@unassigned`;
   *  Agent an employee or `@unassigned`; Label a name or id; Sprint an id, `active` or `none`; Priority 0 to 3. A Todo shows
   *  when it passes every field; the values of one field are alternatives. */
  fields?: FieldFilters
  /** When a Todo may start, as the list's `start` takes it: a word (`today`, `week`, `month`, `none`, `ready`, `later`) or a
   *  `<from>..<to>` range of days. The gateway reads the clock at each request. */
  start?: string
  /** When a Todo is due: a word (`today`, `week`, `month`, `none`, `overdue`) or a range, as `start`. */
  due?: string
  /** The Updated filter: Todos last changed today, this week or this month. */
  date?: DateFilter
  q?: string
}

/** The filters with `field` set to `next` (or cleared, when it holds nothing). */
export function withField(f: TodoFilters, field: FilterField, next: FieldFilter | undefined): TodoFilters {
  const fields: FieldFilters = { ...f.fields }
  if (next && next.values.length > 0) fields[field] = next.not ? { values: next.values, not: true } : { values: next.values }
  else delete fields[field]
  const { fields: _old, ...rest } = f
  return Object.keys(fields).length > 0 ? { ...rest, fields } : rest
}

/** The three date filters: when a Todo may start, when it is due, and when it last changed. */
export type DateName = "start" | "due" | "updated"

/** The filters with one date set to `value` (or cleared). */
export function withDate(f: TodoFilters, name: DateName, value: string | undefined): TodoFilters {
  const key = name === "updated" ? "date" : name
  const { [key]: _old, ...rest } = f
  return value === undefined ? rest : ({ ...rest, [key]: value } as TodoFilters)
}

export const dateOf = (f: TodoFilters, name: DateName): string | undefined => (name === "updated" ? f.date : f[name])

/** A field's choice, when it has one. */
export function fieldOf(f: TodoFilters, field: FilterField): FieldFilter | undefined {
  const entry = f.fields?.[field]
  return entry && entry.values.length > 0 ? entry : undefined
}

/** Transport-only work-item ids must never cross into user-facing metadata. */
export function publicWorkItemReference(value: string | null | undefined): string | null {
  const reference = value?.trim() ?? ""
  if (!reference || /(?:^|[^a-z0-9])wi_[a-z0-9_-]+/i.test(reference)) return null
  return reference
}

/** How many filter chips are set away from their default. Search is separate. `hideDepartment` is a board that is its own
 *  department (or a sub-board): a department filter held there is not applied, so it is not counted. */
export function activeFilterCount(f: TodoFilters, opts?: { hideDepartment?: boolean }): number {
  let n = 0
  if (f.status !== "open") n++
  for (const field of FILTER_FIELDS) if (fieldOf(f, field) && !(opts?.hideDepartment && field === "department")) n++
  if (f.date) n++
  if (f.start) n++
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

// NOTE: there is deliberately NO client-side re-filter of server results. The gateway owns every filter (`q`
// escaped-LIKE over title+body, `since`/`until`, the list fields, `start` and `due`), so column counts, totals and
// paging follow what is shown; a client-side pass would silently discard matches the server counts (shipped bug,
// QA 2026-07-10).

/** URL ⇄ filter mapping, so a filtered view is shareable and survives refresh. */
export function filtersToSearchParams(f: TodoFilters): URLSearchParams {
  const p = new URLSearchParams()
  if (f.status !== "open") p.set("status", f.status)
  writeFieldFilters(f.fields, p)
  if (f.date) p.set("date", f.date)
  if (f.start) p.set("start", f.start)
  if (f.due) p.set("due", f.due)
  const safeQuery = publicWorkItemReference(f.q)
  if (safeQuery) p.set("q", safeQuery)
  return p
}

const STATUS_FILTER_VALUES: ReadonlySet<string> = new Set([
  "all", "backlog", "executing", "blocked", "in_review", "done", "cancelled",
])
const DATE_VALUES: ReadonlySet<string> = new Set(["today", "week", "month"])

export function filtersFromSearchParams(p: URLSearchParams): TodoFilters {
  const f: TodoFilters = { status: "open" }
  const status = p.get("status")
  if (status && STATUS_FILTER_VALUES.has(status)) f.status = status as StatusFilter
  const fields = readFieldFilters(p)
  if (Object.keys(fields).length > 0) f.fields = fields
  const date = p.get("date")
  if (date && DATE_VALUES.has(date)) f.date = date as DateFilter
  // `startable=true` is the on/off Start option this replaced; it is the "Can start now" choice.
  const start = readDateValue("start", p.get("start")) ?? (p.get("startable") === "true" ? "ready" : undefined)
  if (start) f.start = start
  // The words a link carried when Due was a window on the page (`overdue`, `today`, `week`, `month`) are the gateway's words.
  const due = readDateValue("due", p.get("due"))
  if (due) f.due = due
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
const FILTER_PARAM_KEYS: readonly string[] = ["status", ...FILTER_FIELD_PARAMS, "assignee", "date", "start", "startable", "due", "q"]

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
