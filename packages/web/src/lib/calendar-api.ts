import { del, get, patch, post, put } from "./api"

/* The calendar's HTTP surface as the views read it (specs/013-todo-calendar/contracts/calendar-api.md). The
 * routes answer only while the calendar is enabled. A request with no owner is about the caller's own calendar:
 * an instance owner's is `@operator` (call C27). */

export type DeadlineStateWire = "on_track" | "at_risk" | "will_miss" | "missed"
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"
export type WallRange = [string, string]

export interface ScheduleWire {
  id: string
  name: string
  timeZone: string | null
  weekly: Partial<Record<Weekday, WallRange[]>>
}

export type OverrideKind = "start_later" | "stop_early" | "block" | "off"

export interface OverrideWire {
  date: string
  kind: OverrideKind
  /** The parts of the day that stay open (FR-029a). */
  ranges: WallRange[]
  reason?: string | null
}

export interface RepeatWire {
  freq: "daily" | "weekly" | "monthly"
  interval: number
  days?: (Weekday | number)[]
  until?: string
}

export interface BusyWire {
  id: string
  title: string
  start: string
  end: string
  allDay: boolean
  repeat: RepeatWire | null
  bufferBeforeMin: number | null
  bufferAfterMin: number | null
  seriesStart: string
  seriesEnd: string
}

/** A meeting from the external calendar; `title` only for its owner and granted employees. */
export interface ExternalWire {
  id: string
  start: string
  end: string
  allDay?: boolean
  title?: string
}

export type BlockSourceWire = "placer" | "run" | "person" | "fixed" | "google"

export interface BlockWire {
  id: string
  /** Absent for a viewer who may not read the Todo: the block then reads as busy time. */
  todoId?: string
  title?: string | null
  start: string
  end: string
  source: BlockSourceWire
  pinned: boolean
  doneMin: number
  deadlineState: DeadlineStateWire | null
  private: boolean
  reason: string
}

export interface DeadlineWire {
  todoId: string
  title: string
  dueAt: string
  dateOnly: boolean
  kind: "soft" | "hard"
  state: DeadlineStateWire | null
}

export type UnplacedWhy = "no_free_time" | "beyond_horizon" | "no_schedule" | "no_single_slot"

export interface UnscheduledWire {
  todoId: string
  title: string
  dueAt: string | null
  estimateKind: "confirmed" | "suggested" | "default" | null
  remainingMin: number | null
  reason: UnplacedWhy | null
}

export type AtRiskWire =
  | { kind: "deadline"; todoId: string; title: string | null; state: Exclude<DeadlineStateWire, "on_track">; shortfallMin: number; dueAt?: string; reason?: string | null }
  | { kind: "unplaced"; todoId: string; title: string | null; min: number; why: UnplacedWhy }
  | { kind: "needs_estimate"; todoId: string; title: string | null }
  | { kind: "conflict"; todoId: string; title: string | null; blockId: string | null; with: { kind: "todo" | "busy" | "external" | "override"; id?: string } }

export interface DayLoadWire {
  date: string
  freeMin: number
  plannedMin: number
  loadPercent: number | null
  level: "ok" | "near" | "over"
}

/** The last scheduler run; null until the runs unit stores one. */
export interface RunWire {
  id: string
  status: "skipped" | "refused" | "running" | "applied" | "failed" | "interrupted" | "undone"
  startedAt: string
  endedAt: string | null
  summary?: string | null
}

export interface SyncWire {
  connected: boolean
  lastSyncAt: string | null
  status: string | null
  lastError: string | null
}

export interface BlockChangeWire {
  kind: "added" | "moved" | "removed"
  blockId: string
  todoId: string
  title: string | null
  start: string
  end: string
  from: { start: string; end: string } | null
  reason: string
  actor: string
  at: string
}

export interface CalendarWire {
  owner: string
  timeZone: string
  from: string
  to: string
  schedules: ScheduleWire[]
  overrides: OverrideWire[]
  busy: BusyWire[]
  external: ExternalWire[]
  blocks: BlockWire[]
  deadlines: DeadlineWire[]
  unscheduled: UnscheduledWire[]
  atRisk: AtRiskWire[]
  days: DayLoadWire[]
  lastRun: RunWire | null
  sync: SyncWire
  changedSinceSeen: BlockChangeWire[]
}

export interface CalendarSettingsWire {
  owner: string
  enabled: boolean
  timeZone: string
  defaultScheduleId: string | null
}

export type FixKind = "move_deadline" | "make_hard" | "shorten_estimate" | "free_block" | "raise_priority"

export interface FixWire {
  kind: FixKind
  dueAt?: string
  dateOnly?: boolean
  estimateMin?: number
  priority?: number
  blockId?: string
  busyId?: string
  title?: string
  /** Where the fix leaves the deadline. */
  state: DeadlineStateWire
  shortfallMin: number
}

export interface FixesWire {
  todoId: string
  deadlineState: DeadlineStateWire | null
  riskReason: string | null
  shortfallMin: number
  fixes: FixWire[]
  version: number
}

export type SeriesKindWire = "must_do" | "skippable"

/** A series' rule (FR-040): the weekdays of a weekly one, the day of the month of a monthly one. */
export interface SeriesRuleWire {
  freq: "daily" | "weekly" | "monthly"
  interval: number
  days?: Weekday[]
  monthDay?: number
}

export interface SeriesTemplateWire {
  title: string
  body?: string | null
  priority?: number
  estimateMin?: number | null
}

export type OccurrenceOutcomeWire = "done" | "skipped" | "skipped_by_person"

export interface OccurrenceWire {
  seriesId: string
  /** The local date the occurrence's period starts. */
  periodStart: string
  todoId: string
  dueAt: string
  outcome: OccurrenceOutcomeWire | null
  closedAt: string | null
  /** The Todo's status, or null once it is gone. */
  status: string | null
}

export interface SeriesWire {
  id: string
  owner: string
  board: string
  template: SeriesTemplateWire
  rule: SeriesRuleWire
  /** `HH:MM` in the owner's zone; null for an auto-scheduled series. */
  fixedTime: string | null
  kind: SeriesKindWire
  stackLimit: number
  leadMin: number
  startsOn: string
  endsOn: string | null
  paused: boolean
  openCount: number
  /** Open occurrences past their deadline: the "×2 overdue" of a must-do stack. */
  overdueCount: number
  /** A must-do series with periods owed and no room for them (FR-044). */
  atRisk: { kind: "stack_full"; open: number; limit: number; waiting: number } | null
  problem: { code: "board_unreadable" | "board_read_only" | "board_archived"; message: string } | null
  /** Its owner lost its board: the title is empty and no occurrence is named. */
  private: boolean
  nextPeriod: string | null
  /** The open ones, and the ones closed in the last two weeks, so a skipped one can be shown faded on its day. */
  occurrences: OccurrenceWire[]
  version: number
}

export interface SeriesInput {
  board: string
  template: SeriesTemplateWire
  rule: SeriesRuleWire
  fixedTime: string | null
  kind: SeriesKindWire
  stackLimit?: number
  startsOn: string
  endsOn: string | null
  paused?: boolean
}

const query = (params: Record<string, string | undefined>): string => {
  const set = Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)
  return set.length > 0 ? `?${new URLSearchParams(set)}` : ""
}

const enc = encodeURIComponent

export const getCalendar = (params: { owner?: string; from: string; to: string }) =>
  get<CalendarWire>(`/api/calendar${query(params)}`)

export const getCalendarSettings = (owner?: string) =>
  get<CalendarSettingsWire>(`/api/calendar/settings${query({ owner })}`)

export const enableCalendar = (owner?: string) =>
  patch<CalendarSettingsWire>("/api/calendar/settings", { ...(owner ? { owner } : {}), enabled: true })

export interface BusyInput {
  title: string
  start: string
  end: string
  allDay: boolean
  repeat: RepeatWire | null
  bufferBeforeMin: number | null
  bufferAfterMin: number | null
}

const owned = <T extends object>(owner: string | undefined, body: T) => (owner ? { owner, ...body } : body)

export const createBusy = (owner: string | undefined, input: BusyInput) => post("/api/calendar/busy", owned(owner, input))
export const patchBusy = (id: string, input: Partial<BusyInput>) => patch(`/api/calendar/busy/${enc(id)}`, input)
export const deleteBusy = (id: string) => del(`/api/calendar/busy/${enc(id)}`)

export const createTimeOff = (owner: string | undefined, from: string, to: string) =>
  post("/api/calendar/time-off", owned(owner, { from, to }))

export const putOverride = (owner: string | undefined, date: string, kind: OverrideKind, ranges: WallRange[]) =>
  put(`/api/calendar/overrides/${enc(date)}`, owned(owner, { kind, ranges }))
export const resetOverride = (owner: string | undefined, date: string) =>
  del(`/api/calendar/overrides/${enc(date)}${query({ owner })}`)

export const createBlock = (owner: string | undefined, todoId: string, start: string, end: string) =>
  post("/api/calendar/blocks", owned(owner, { todoId, start, end }))
export const patchBlock = (id: string, body: { start?: string; end?: string; pinned?: boolean; doneMin?: number }) =>
  patch(`/api/calendar/blocks/${enc(id)}`, body)

export const replanFromNow = (owner?: string) => post("/api/calendar/replan-from-now", owned(owner, {}))
export const deferDayLoad = (owner: string | undefined, date: string) =>
  post(`/api/calendar/day-load/${enc(date)}/defer`, owned(owner, {}))
export const markChangesSeen = (owner?: string) => post("/api/calendar/changes/seen", owned(owner, {}))

export const getDeadlineFixes = (todoId: string) => get<FixesWire>(`/api/work-items/${enc(todoId)}/deadline-fixes`)

export function applyDeadlineFix(todoId: string, fix: FixWire): Promise<FixesWire> {
  const { state: _state, shortfallMin: _shortfallMin, title: _title, ...body } = fix
  return post<FixesWire>(`/api/work-items/${enc(todoId)}/deadline-fixes`, body)
}

export const getSeries = (owner?: string) => get<{ owner: string; series: SeriesWire[] }>(`/api/calendar/series${query({ owner })}`)
export const createSeries = (owner: string | undefined, input: SeriesInput) => post<{ series: SeriesWire }>("/api/calendar/series", owned(owner, input))
/** A change to a series. One that takes it off a private board is refused until `confirm` is sent with it. */
export const patchSeries = (id: string, input: Partial<SeriesInput>, confirm = false) =>
  patch<{ series: SeriesWire }>(`/api/calendar/series/${enc(id)}`, confirm ? { ...input, confirm } : input)
export const deleteSeries = (id: string, closeOpen: boolean) => del(`/api/calendar/series/${enc(id)}${query({ closeOpen: closeOpen ? "true" : undefined })}`)
export const skipOccurrence = (todoId: string) => post(`/api/calendar/occurrences/${enc(todoId)}/skip`, {})
