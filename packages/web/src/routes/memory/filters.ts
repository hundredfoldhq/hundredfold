/*
 * What the Memory page shows, as its address holds it and as the list request asks for it. Pure: no React, no fetching.
 * A value a link cannot mean is dropped on read, so an old or hand-written address never makes every request fail.
 */
import { parseDateRange } from "@/lib/todo-filter-params"
import type { MemoryKind } from "@/lib/memory-api"

export type StrengthBand = "strong" | "fading" | "nearly"
export type MemorySort = "relevance" | "newest" | "strength"

export interface MemoryFilters {
  /** One store, or null for every store the viewer may read. */
  store: string | null
  q: string
  kind: MemoryKind | null
  writer: string | null
  /** `today`, `7d`, `30d`, `90d`, or a `from..to` range of days, either end open. */
  written: string | null
  strength: StrengthBand | null
  /** Project refs, `<department>:<slug>`. */
  projects: string[]
  todo: string | null
  session: string | null
  /** Null is the default: best match while searching, else newest. */
  sort: MemorySort | null
}

export const NO_FILTERS: MemoryFilters = {
  store: null, q: "", kind: null, writer: null, written: null, strength: null, projects: [], todo: null, session: null, sort: null,
}

/** The gateway's cap on the projects one request may name. */
export const MAX_PROJECTS = 50
export const MAX_QUERY = 4000
/** The most a search answers, and the list's page. */
export const MAX_FOUND = 200
export const PAGE_SIZE = 50

export const WRITTEN_CHOICES = [
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
]

const WRITTEN_DAYS: Record<string, number> = { today: 1, "7d": 7, "30d": 30, "90d": 90 }
const BANDS: readonly StrengthBand[] = ["strong", "fading", "nearly"]
const TODO_ID = /^[a-z]{3}-[1-9][0-9]*$/i

const oneOf = <T extends string>(value: string | null, values: readonly T[]): T | null =>
  value !== null && (values as readonly string[]).includes(value) ? (value as T) : null

const written = (value: string | null): string | null =>
  value !== null && (Object.hasOwn(WRITTEN_DAYS, value) || parseDateRange(value) !== null) ? value : null

export function readFilters(params: URLSearchParams): MemoryFilters {
  const q = (params.get("q") ?? "").slice(0, MAX_QUERY)
  const sort = oneOf<MemorySort>(params.get("sort"), ["relevance", "newest", "strength"])
  return {
    store: params.get("store") || null,
    q,
    kind: oneOf(params.get("kind"), ["fact", "log"]),
    writer: params.get("writer") || null,
    written: written(params.get("written")),
    strength: oneOf(params.get("strength"), BANDS),
    projects: [...new Set(params.getAll("project").filter(Boolean))].slice(0, MAX_PROJECTS),
    todo: params.get("todo") || null,
    session: params.get("session") || null,
    // Best match is the order of a search and of nothing else.
    sort: sort === "relevance" ? null : sort,
  }
}

const OWN_KEYS = ["store", "q", "kind", "writer", "written", "strength", "project", "todo", "session", "sort"] as const

/** The address with these filters in it, keeping what else it holds. */
export function writeFilters(filters: MemoryFilters, current: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(current)
  for (const key of OWN_KEYS) next.delete(key)
  const single = [
    ["store", filters.store], ["q", filters.q || null], ["kind", filters.kind], ["writer", filters.writer], ["written", filters.written],
    ["strength", filters.strength], ["todo", filters.todo], ["session", filters.session], ["sort", filters.sort],
  ] as const
  for (const [key, value] of single) if (value !== null) next.set(key, value)
  for (const ref of filters.projects) next.append("project", ref)
  return next
}

/** A search's text as it is asked for: the box may hold spaces alone, which ask for nothing. */
export const searchText = (filters: MemoryFilters): string => filters.q.trim()

export const sortOf = (filters: MemoryFilters): MemorySort => filters.sort ?? (searchText(filters) ? "relevance" : "newest")

/** How many of the filter fields are set; the store, the search and the order are not among them. */
export function filterCount(filters: MemoryFilters): number {
  const { kind, writer, written: when, strength, projects, todo, session } = filters
  return [kind, writer, when, strength, projects.length > 0 ? projects : null, todo ?? session].filter((value) => value !== null).length
}

/** Everything that narrows the list, cleared; the store and the order stay. */
export const cleared = (filters: MemoryFilters): MemoryFilters => ({ ...NO_FILTERS, store: filters.store, sort: filters.sort })

export const isNarrowed = (filters: MemoryFilters): boolean => filterCount(filters) > 0 || searchText(filters) !== ""

/** The one field that takes a Todo id or a session's. */
export function withSource(filters: MemoryFilters, value: string): MemoryFilters {
  const text = value.trim()
  if (!text) return { ...filters, todo: null, session: null }
  return TODO_ID.test(text) ? { ...filters, todo: text.toUpperCase(), session: null } : { ...filters, todo: null, session: text }
}

/** The instants a day of the viewer's own calendar begins and ends at, `back` days before `now`. */
function dayBound(year: number, month: number, day: number, end: boolean): string {
  return new Date(year, month, day, ...(end ? [23, 59, 59, 999] as const : [0, 0, 0, 0] as const)).toISOString()
}

const boundOf = (day: string, end: boolean): string => {
  const [year, month, date] = day.split("-").map(Number)
  return dayBound(year!, month! - 1, date!, end)
}

function writtenBounds(value: string, now: Date): { from?: string; to?: string } {
  const days = WRITTEN_DAYS[value]
  if (days !== undefined) return { from: dayBound(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1), false) }
  const range = parseDateRange(value)
  return { ...(range?.from ? { from: boundOf(range.from, false) } : {}), ...(range?.to ? { to: boundOf(range.to, true) } : {}) }
}

/** The bands as the gateway takes them, both ends included: the upper one stops just short of the next band. */
const BOUNDS: Record<StrengthBand, Record<string, string>> = {
  strong: { minStrength: "0.5" },
  fading: { minStrength: "0.15", maxStrength: "0.4999999" },
  nearly: { maxStrength: "0.1499999" },
}

/** Which entries a section lists. */
export type MemoryState = "live" | "pinned" | "archived"

/** The list request for these filters. A search has no cursor, and reaches further only by a larger `limit`. */
export function listQuery(filters: MemoryFilters, { limit, cursor, now, state = "live" }: { limit: number; cursor?: string; now: Date; state?: MemoryState }): URLSearchParams {
  const q = searchText(filters)
  const params = new URLSearchParams()
  const single: Array<[string, string | null | undefined]> = [
    ["store", filters.store], ["q", q], ["kind", filters.kind], ["writer", filters.writer], ["todo", filters.todo],
    ["session", filters.session], ["sort", sortOf(filters)], ["cursor", q ? undefined : cursor], ["state", state === "live" ? undefined : state],
    ...Object.entries(filters.written ? writtenBounds(filters.written, now) : {}),
    ...Object.entries(filters.strength ? BOUNDS[filters.strength] : {}),
  ]
  for (const [key, value] of single) if (value) params.set(key, value)
  for (const ref of filters.projects) params.append("project", ref)
  params.set("limit", String(limit))
  return params
}
