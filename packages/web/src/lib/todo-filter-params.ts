// The board's field filters and date filters: their shapes, and how they read from and write to the address and
// the stored copy (one vocabulary for both). Pure and framework-free. What comes back is always usable by the
// gateway, which refuses a request for more than 50 values of one field, a value past 200 characters, an
// unknown source or priority, or a malformed date: a link or a stored value from an older build can therefore
// never make every board request fail. Unusable values are dropped on read.

import { isProjectRef } from "./project-ref"

/** The fields that take a list of values. */
export const FILTER_FIELDS = ["person", "agent", "label", "sprint", "priority", "source", "department", "project"] as const
export type FilterField = (typeof FILTER_FIELDS)[number]

/** One field's choice: any of `values`, or (`not`) none of them. */
export interface FieldFilter {
  values: string[]
  not?: boolean
}
export type FieldFilters = Partial<Record<FilterField, FieldFilter>>

/** The gateway's caps on one field's list. */
export const MAX_FIELD_VALUES = 50
export const MAX_FIELD_VALUE_LENGTH = 200

/** The name each field has on the list request (`is.<name>` / `not.<name>`). */
export const WIRE_FIELD = {
  person: "humanAssignee",
  agent: "assignee",
  label: "label",
  sprint: "sprint",
  priority: "priority",
  source: "source",
  department: "department",
  project: "project",
} as const satisfies Record<FilterField, string>
export type WireField = (typeof WIRE_FIELD)[FilterField]

const SOURCE_VALUES: ReadonlySet<string> = new Set(["human", "delegation", "cron", "workflow", "session", "connector", "goal"])

/** Control characters read as spaces, as the gateway reads them, so a value of nothing else is blank. */
function withoutControlChars(value: string): string {
  let out = ""
  for (const char of value) {
    const code = char.charCodeAt(0)
    out += code <= 0x1f || code === 0x7f ? " " : char
  }
  return out
}

/** Whether the gateway would take `value` for `field`: the ones it answers with a 400 are left out, so one stale link or
 *  stored value cannot fail every board request. */
function usable(field: FilterField, value: string): boolean {
  if (value.length === 0 || value.length > MAX_FIELD_VALUE_LENGTH) return false
  if (field === "project") return isProjectRef(value)
  if (field === "priority") return /^[0-3]$/.test(value)
  if (field === "source") return SOURCE_VALUES.has(value)
  if (field === "sprint") return !/^all$/i.test(value)
  if (field === "label") return value === "@none" || /[a-z0-9]/i.test(value)
  return true
}

/** The usable values of a list, in order, each once. `active` and `none` are the gateway's sprint words in any case. */
export function cleanFieldValues(field: FilterField, raw: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    let value = withoutControlChars(entry).trim()
    if (field === "sprint" && /^(active|none)$/i.test(value)) value = value.toLowerCase()
    if (!usable(field, value) || seen.has(value)) continue
    seen.add(value)
    out.push(value)
    if (out.length >= MAX_FIELD_VALUES) break
  }
  return out
}

/** The fields a URL holds. Each is read as the plain name (is) or `not.<name>` (is not); a field is one or the other, and
 *  the plain name wins when a hand-made link carries both. The single `assignee` param the Agent filter began as still reads
 *  as Agent. */
export function readFieldFilters(p: URLSearchParams): FieldFilters {
  const out: FieldFilters = {}
  for (const field of FILTER_FIELDS) {
    const is = cleanFieldValues(field, p.getAll(field))
    const not = is.length > 0 ? [] : cleanFieldValues(field, p.getAll(`not.${field}`))
    if (is.length > 0) out[field] = { values: is }
    else if (not.length > 0) out[field] = { values: not, not: true }
  }
  if (!out.agent) {
    const legacy = cleanFieldValues("agent", [p.get("assignee") ?? ""])
    if (legacy.length > 0) out.agent = { values: legacy }
  }
  return out
}

/** Writes each field under its URL name, as `readFieldFilters` reads it. */
export function writeFieldFilters(fields: FieldFilters | undefined, p: URLSearchParams): void {
  for (const field of FILTER_FIELDS) {
    const entry = fields?.[field]
    if (!entry || entry.values.length === 0) continue
    for (const value of entry.values) p.append(entry.not ? `not.${field}` : field, value)
  }
}

/** Every param name a filtered URL can carry, for "does this URL name a filter". Written out, so the bundler can drop it
 *  with the code that reads it (a test holds it to FILTER_FIELDS). */
export const FILTER_FIELD_PARAMS = [
  "person", "agent", "label", "sprint", "priority", "source", "department", "project",
  "not.person", "not.agent", "not.label", "not.sprint", "not.priority", "not.source", "not.department", "not.project",
] as const

// ── Dates ───────────────────────────────────────────────────────────────────

/** The words the list's `start` and `due` params take besides a range. */
export const START_WORDS = ["today", "week", "month", "none", "ready", "later"] as const
export const DUE_WORDS = ["today", "week", "month", "none", "overdue"] as const
export type DateKind = "start" | "due"

const DAY = /^\d{4}-\d{2}-\d{2}$/
function realDay(day: string): boolean {
  if (!DAY.test(day)) return false
  const time = Date.parse(`${day}T00:00:00.000Z`)
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === day
}

/** A range as the list takes it: `<from>..<to>`, either end optional. */
export function dateRangeValue(from: string | undefined, to: string | undefined): string | undefined {
  return from || to ? `${from ?? ""}..${to ?? ""}` : undefined
}

/** The two ends of a range value, or null when it is not a usable one (no end, a bad day, ends the wrong way round). */
export function parseDateRange(value: string): { from?: string; to?: string } | null {
  const match = /^([^.]*)\.\.([^.]*)$/.exec(value)
  if (!match) return null
  const from = match[1] || undefined
  const to = match[2] || undefined
  const ends = [from, to].filter((day): day is string => day !== undefined)
  if (ends.length === 0 || !ends.every(realDay)) return null
  return ends.length === 2 && ends[0]! > ends[1]! ? null : { from, to }
}

/** Whether `value` is a word or range the list takes for this date. */
export function isDateValue(kind: DateKind, value: string): boolean {
  const words: readonly string[] = kind === "start" ? START_WORDS : DUE_WORDS
  return words.includes(value) || parseDateRange(value) !== null
}

/** A date value from the address or the store, or undefined when it is not a usable one. */
export function readDateValue(kind: DateKind, raw: string | null): string | undefined {
  const value = raw?.trim()
  return value && isDateValue(kind, value) ? value : undefined
}

/** Whether what a date filter shows moves with the clock: every word but `none`, and no range. */
export function dateValueFollowsClock(value: string | undefined): boolean {
  return value !== undefined && value !== "none" && parseDateRange(value) === null
}
