// The board's filters: their shape, the URL and the stored copy they are read from and written to, and what is counted.
// Pure and framework-free, and apart from lib/todos.ts so the code that only the Todos board reads stays out of the
// chunk the whole app loads. The gateway owns the truth; this only arranges what is asked for.

import type { WorkItemStatusWire } from "./api"
import { publicWorkItemReference } from "./todos"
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
import { refDepartment } from "./project-ref"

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

/** The project refs a Department choice leaves possible: ticking departments drops the projects outside them, and
 *  "is not" some the ones inside them, since the two together could only be empty. */
function projectsWithin(project: FieldFilter, department: FieldFilter): FieldFilter | undefined {
  const values = project.values.filter((ref) => department.values.includes(refDepartment(ref)) !== (department.not === true))
  return values.length > 0 ? { ...project, values } : undefined
}

/** The filters with `field` set to `next` (or cleared, when it holds nothing). */
export function withField(f: TodoFilters, field: FilterField, next: FieldFilter | undefined): TodoFilters {
  const fields: FieldFilters = { ...f.fields }
  if (next && next.values.length > 0) fields[field] = next.not ? { values: next.values, not: true } : { values: next.values }
  else delete fields[field]
  if (field === "department" && fields.department && fields.project) {
    const project = projectsWithin(fields.project, fields.department)
    if (project) fields.project = project
    else delete fields.project
  }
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

/** How many filter chips are set away from their default. Search is separate. `hideDepartment` is a board that is its own
 *  department: a department filter held there is not applied, so it is not counted. `hideProject` is a board that
 *  applies no Project filter. */
export function activeFilterCount(f: TodoFilters, opts?: { hideDepartment?: boolean; hideProject?: boolean }): number {
  let n = 0
  if (f.status !== "open") n++
  const hidden = (field: FilterField) => (field === "department" ? opts?.hideDepartment : field === "project" && opts?.hideProject)
  for (const field of FILTER_FIELDS) if (fieldOf(f, field) && !hidden(field)) n++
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

/** The three dates a URL can hold. `startable=true` is the on/off Start option this replaced, which is the "Can start now"
 *  choice; the words a link carried when Due was a window on the page (`overdue`, `today`, `week`, `month`) are the
 *  gateway's own. */
function readDates(p: URLSearchParams): Pick<TodoFilters, "date" | "start" | "due"> {
  const date = p.get("date")
  const start = readDateValue("start", p.get("start")) ?? (p.get("startable") === "true" ? "ready" : undefined)
  const due = readDateValue("due", p.get("due"))
  return {
    ...(date && DATE_VALUES.has(date) ? { date: date as DateFilter } : {}),
    ...(start ? { start } : {}),
    ...(due ? { due } : {}),
  }
}

export function filtersFromSearchParams(p: URLSearchParams): TodoFilters {
  const f: TodoFilters = { status: "open" }
  const status = p.get("status")
  if (status && STATUS_FILTER_VALUES.has(status)) f.status = status as StatusFilter
  const fields = readFieldFilters(p)
  if (Object.keys(fields).length > 0) f.fields = fields
  Object.assign(f, readDates(p))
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
export function hasFilterParams(p: URLSearchParams): boolean {
  // Built in the call, not at load: a module-level list of calls is kept by the bundler whether or not the board is open.
  return ["status", ...FILTER_FIELD_PARAMS, "assignee", "date", "start", "startable", "due", "q"].some((key) => p.has(key))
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
